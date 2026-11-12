/**
 * ====================================================================================
 * ĐỒ ÁN MÔN HỌC: IOT VÀ ỨNG DỤNG - ĐỀ XUẤT HỆ THỐNG CẢNH BÁO SẠT LỞ ĐẤT DO MƯA
 * MÃ NGUỒN VI ĐIỀU KHIỂN: ESP8266 NODE CHÂN DỐC (node_bottom)
 * 
 * Linh kiện kết nối:
 * 1. Cảm biến MPU6050 (I2C): D1=SCL (GPIO5), D2=SDA (GPIO4), VCC=3V3, GND=GND
 *    (LƯU Ý: TỰ ĐỘNG NHẬN DIỆN MPU6050. KHI CHƯA CẮM MPU6050, BẠN CÓ THỂ NHẤN NÚT "FLASH"
 *     TRÊN BO NODEMCU ĐỂ GIẢ LẬP SẠT LỞ DỐC TEST BARIE & CÒI!)
 * 2. Cảm biến độ ẩm đất #2 (Chân dốc): AO -> A0 của ESP8266
 * 3. Động cơ Servo SG90 (Barie):
 *    - Dây Cam (Tín hiệu) -> D5 (GPIO14)
 *    - Dây Đỏ  (VCC)     -> VIN (hoặc nguồn 5V riêng)
 *    - Dây Nâu (GND)     -> GND
 * 4. Còi Buzzer:
 *    - Chân I/O -> D6 (GPIO12)
 *    - Chân VCC -> 3V3 / VIN
 *    - Chân GND -> GND
 * 5. Cụm 3 Đèn LED (mắc kèm điện trở 220Ω):
 *    - LED Xanh   (NORMAL)   -> Chân D7 (GPIO13)
 *    - LED Vàng   (WATCH)    -> Chân D8 (GPIO15)
 *    - LED Đỏ     (MOVEMENT) -> Chân D2 (GPIO4) & Chân D0 (GPIO16)
 * ====================================================================================
 */

#include <ESP8266WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Servo.h>
#include <Wire.h>

// ----------------- CẤU HÌNH WI-FI & MQTT BROKER -----------------
const char* WIFI_SSID     = "Nha tro vui ve";          // Tên Wi-Fi
const char* WIFI_PASS     = "nhatrovuive";      // Mật khẩu Wi-Fi
const char* MQTT_SERVER   = "192.168.1.226";            // IP LAN của máy tính chạy server
const int   MQTT_PORT     = 1883;
const char* MQTT_USER     = "iot_user";
const char* MQTT_PASSWORD = "iot_secure_pass2026";
const char* CLIENT_ID     = "esp8266_node_bottom";

// ----------------- ĐỊNH NGHĨA CHÂN PHẦN CỨNG -----------------
#define PIN_SERVO         14  // Chân D5 (GPIO14) - Động cơ servo SG90
#define PIN_BUZZER        12  // Chân D6 (GPIO12) - Còi Buzzer (I/O)
#define PIN_LED_GREEN     13  // Chân D7 (GPIO13) - LED Xanh (NORMAL)
#define PIN_LED_YELLOW    15  // Chân D8 (GPIO15) - LED Vàng (WATCH)
#define PIN_LED_RED       16  // Chân D0 (GPIO16) - LED Đỏ (MOVEMENT) chuẩn thiết kế ban đầu
#define PIN_LED_ONBOARD   2   // Chân D4 (GPIO2)  - Đèn LED xanh tích hợp trên bo NodeMCU
#define PIN_SOIL_ADC      A0  // Chân A0 đọc độ ẩm đất chân dốc
#define PIN_BUTTON_SIM    0   // Nút FLASH tích hợp trên bo NodeMCU (GPIO0 / D3) dùng để giả lập sạt lở

// ----------------- CẤU HÌNH GÓC SERVO BARIE -----------------
#define BARRIER_ANGLE_OPEN    0   // Góc mở barie
#define BARRIER_ANGLE_CLOSED  90  // Góc hạ barie đóng đường

// Ngưỡng góc nghiêng tự động kích hoạt cảnh báo cục bộ tại chân dốc
#define LOCAL_TILT_FAILSAFE_THRESHOLD 2.5 // độ

// ----------------- KHỞI TẠO ĐỐI TƯỢNG -----------------
WiFiClient espClient;
PubSubClient mqttClient(espClient);
Servo barrierServo;

// ----------------- BIẾN TRẠNG THÁI -----------------
String barrierState = "OPEN";
bool buzzerActive = false;
String currentLedState = "GREEN";
String controlMode = "AUTO"; // "AUTO" hoặc "MANUAL"
bool localAlarmLatched = false;
String lastSystemState = "NORMAL";

// Trạng thái cảm biến MPU6050
bool mpuAvailable = false;
const uint8_t MPU_ADDR = 0x68;
float zeroTiltX = 0.0;
float zeroTiltY = 0.0;

unsigned long lastTelemetryTime = 0;
const unsigned long TELEMETRY_INTERVAL = 2000; // 2 giây

void setupWiFi();
void reconnectMQTT();
void mqttCallback(char* topic, byte* payload, unsigned int length);
void setLed(String color);
void checkMPU6050();
void readMPU6050(float &tiltX, float &tiltY, float &tiltDelta);
float readSoilMoisture();
void handleCommand(JsonObject doc);
void sendAck(const char* cmdId, bool ok, const char* msg);

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n--- Khởi động ESP8266 Node Bottom (Chân dốc) ---");

  // Cấu hình I/O
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_LED_YELLOW, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_LED_ONBOARD, OUTPUT);
  pinMode(PIN_BUTTON_SIM, INPUT_PULLUP);
  digitalWrite(PIN_BUZZER, LOW);
  digitalWrite(PIN_LED_ONBOARD, HIGH); // Tắt đèn onboard (Active-LOW)

  // --- CHU TRÌNH TEST TỰ ĐỘNG PHẦN CỨNG (SELF-TEST) KHI BẤM RST ---
  // Mỗi đèn sáng 700ms để bạn quan sát mắt thường cực kỳ rõ ràng
  Serial.println(">>> [SELF-TEST] 1. Test LED Xanh (D7)...");
  setLed("GREEN");
  digitalWrite(PIN_LED_ONBOARD, LOW); // Nháy đèn xanh trên bo mạch xác nhận ESP8266 đang chạy
  delay(700);

  Serial.println(">>> [SELF-TEST] 2. Test LED Vàng (D8)...");
  setLed("YELLOW");
  delay(700);

  Serial.println(">>> [SELF-TEST] 3. Test LED Đỏ (D0)...");
  setLed("RED");
  delay(700);

  Serial.println(">>> [SELF-TEST] 4. Test Còi Buzzer (D6)...");
  digitalWrite(PIN_BUZZER, HIGH);
  delay(350);
  digitalWrite(PIN_BUZZER, LOW);

  // Trở về trạng thái ban đầu: LED Xanh sáng, còi tắt
  setLed("GREEN");
  digitalWrite(PIN_LED_ONBOARD, HIGH);

  // Khởi tạo Servo barie
  barrierServo.attach(PIN_SERVO);
  barrierServo.write(BARRIER_ANGLE_OPEN);
  barrierState = "OPEN";

  // Khởi tạo I2C cho MPU6050 (SDA=D2, SCL=D1)
  Wire.begin(4, 5);
  checkMPU6050();

  // Kết nối Wi-Fi & MQTT
  setupWiFi();
  mqttClient.setServer(MQTT_SERVER, MQTT_PORT);
  mqttClient.setBufferSize(512);
  mqttClient.setCallback(mqttCallback);
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqttClient.connected()) {
      reconnectMQTT();
    }
    mqttClient.loop();
  }

  // Đọc dữ liệu cảm biến
  float tiltX = 0, tiltY = 0, tiltDelta = 0;
  readMPU6050(tiltX, tiltY, tiltDelta);
  float soilMoisture = readSoilMoisture();

  // ----------------- CƠ CHẾ AN TOÀN TẠI CHỖ (LOCAL FAILSAFE) -----------------
  if (tiltDelta >= LOCAL_TILT_FAILSAFE_THRESHOLD) {
    if (!localAlarmLatched) {
      setLed("RED");
      digitalWrite(PIN_BUZZER, HIGH);
      buzzerActive = true;
      if (controlMode == "AUTO") {
        barrierServo.write(BARRIER_ANGLE_CLOSED);
        barrierState = "CLOSED";
      }
      localAlarmLatched = true;
      lastSystemState = "MOVEMENT";
      Serial.println("🚨 [EDGE FAILSAFE] Phát hiện sạt lở! Tự động hạ barie & bật còi tại chỗ!");
    }
  }

  // ----------------- GỬI DỮ LIỆU ĐỊNH KỲ 2 GIÂY -----------------
  unsigned long now = millis();
  if (now - lastTelemetryTime >= TELEMETRY_INTERVAL) {
    lastTelemetryTime = now;

    if (mqttClient.connected()) {
      StaticJsonDocument<256> doc;
      doc["ts"] = (uint32_t)(now / 1000);
      doc["soil_bottom"] = serialized(String(soilMoisture, 1));
      doc["tilt_x"] = serialized(String(tiltX, 2));
      doc["tilt_y"] = serialized(String(tiltY, 2));
      doc["tilt_delta"] = serialized(String(tiltDelta, 2));
      doc["state_local"] = localAlarmLatched ? "MOVEMENT" : (soilMoisture > 65.0 ? "WATCH" : "NORMAL");
      doc["barrier"] = barrierState;
      doc["buzzer"] = buzzerActive;
      doc["led"] = currentLedState;
      doc["rssi"] = WiFi.RSSI();

      char buffer[256];
      serializeJson(doc, buffer);
      bool sentOk = mqttClient.publish("landslide/node_bottom/telemetry", buffer, false);

      if (sentOk) {
        Serial.print("✔ [Node Bottom] Sent OK: ");
      } else {
        Serial.print("❌ [Node Bottom] Publish FAIL: ");
      }
      Serial.println(buffer);
    }
  }

  delay(15);
}

// ----------------- KIỂM TRA SỰ CÓ MẶT CỦA MPU6050 -----------------
void checkMPU6050() {
  Wire.beginTransmission(MPU_ADDR);
  byte error = Wire.endTransmission();
  if (error == 0) {
    mpuAvailable = true;
    Wire.beginTransmission(MPU_ADDR);
    Wire.write(0x6B); // Thanh ghi nguồn
    Wire.write(0);    // Bật cảm biến
    Wire.endTransmission(true);
    Serial.println("✔ Đã tìm thấy cảm biến MPU6050 trên chân I2C (D1/D2)!");
  } else {
    mpuAvailable = false;
    Serial.println("ℹ Chưa cắm MPU6050 -> Kích hoạt chế độ test mô phỏng.");
    Serial.println("👉 MẸO TEST: Bạn có thể BẤM GIỮ NÚT 'FLASH' trên bo mạch để giả lập sạt lở!");
  }
}

// ----------------- ĐỌC GÓC NGHIÊNG / GIA TỐC MPU6050 -----------------
void readMPU6050(float &tiltX, float &tiltY, float &tiltDelta) {
  // Khi chưa có MPU6050: Cho phép dùng nút Flash (GPIO0) để giả lập sạt lở thử nghiệm
  if (!mpuAvailable) {
    if (digitalRead(PIN_BUTTON_SIM) == LOW) {
      // Khi nhấn nút Flash -> Giả lập góc nghiêng tăng vọt 4.5 độ
      tiltX = 3.2;
      tiltY = 2.8;
      tiltDelta = 4.25;
    } else {
      // Bình thường ổn định
      tiltX = 0.5;
      tiltY = -0.2;
      tiltDelta = 0.15;
    }
    return;
  }

  // Khi đã cắm cảm biến MPU6050 thật: Đọc I2C thanh ghi gia tốc
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x3B);
  Wire.endTransmission(false);
  Wire.requestFrom((uint8_t)MPU_ADDR, (size_t)6);

  if (Wire.available() >= 6) {
    int16_t ax = Wire.read() << 8 | Wire.read();
    int16_t ay = Wire.read() << 8 | Wire.read();
    int16_t az = Wire.read() << 8 | Wire.read();

    float fx = (float)ax / 16384.0;
    float fy = (float)ay / 16384.0;
    float fz = (float)az / 16384.0;

    tiltX = atan2(fy, sqrt(fx * fx + fz * fz)) * 180.0 / PI - zeroTiltX;
    tiltY = atan2(-fx, sqrt(fy * fy + fz * fz)) * 180.0 / PI - zeroTiltY;
    tiltDelta = sqrt(tiltX * tiltX + tiltY * tiltY);
  }
}

// ----------------- KẾT NỐI WI-FI -----------------
void setupWiFi() {
  Serial.print("Đang kết nối Wi-Fi: ");
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  int retries = 0;
  while (WiFi.status() != WL_CONNECTED && retries < 25) {
    delay(500);
    Serial.print(".");
    retries++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\n✔ Wi-Fi Node Bottom đã kết nối! IP: " + WiFi.localIP().toString());
  } else {
    Serial.println("\n⚠ Chưa có Wi-Fi. Vi điều khiển chạy chế độ Failsafe độc lập tại chỗ.");
  }
}

// ----------------- KẾT NỐI MQTT BROKER -----------------
void reconnectMQTT() {
  static unsigned long lastAttempt = 0;
  if (millis() - lastAttempt < 3000) return;
  lastAttempt = millis();

  Serial.print("Đang kết nối Mosquitto...");
  if (mqttClient.connect(CLIENT_ID, MQTT_USER, MQTT_PASSWORD, "landslide/node_bottom/status", 1, true, "offline")) {
    Serial.println(" Thành công!");
    mqttClient.publish("landslide/node_bottom/status", "online", true);
    mqttClient.subscribe("landslide/node_bottom/cmd", 1);
    mqttClient.subscribe("landslide/node_bottom/state", 1);
  } else {
    Serial.print(" Thất bại, rc=");
    Serial.println(mqttClient.state());
  }
}

// ----------------- NHẬN LỆNH TỪ SERVER & DASHBOARD -----------------
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  char message[length + 1];
  memcpy(message, payload, length);
  message[length] = '\0';

  String topicStr = String(topic);

  // 1. Nhận trạng thái toàn hệ thống từ Backend
  if (topicStr == "landslide/node_bottom/state") {
    String desiredState = String(message);
    Serial.println("[MQTT] Trạng thái từ Server: " + desiredState);

    // Chỉ đổi LED và Còi khi CHUYỂN TRẠNG THÁI
    // Khi giữ nguyên trạng thái: không tắt đèn và không ghi đè trạng thái tắt còi thủ công
    if (desiredState != lastSystemState) {
      Serial.println("🔄 [STATE TRANSITION] Chuyển từ " + lastSystemState + " sang " + desiredState);
      lastSystemState = desiredState;

      if (desiredState == "MOVEMENT") {
        setLed("RED");
        digitalWrite(PIN_BUZZER, HIGH);
        buzzerActive = true;
        localAlarmLatched = true;
        if (controlMode == "AUTO") {
          barrierServo.write(BARRIER_ANGLE_CLOSED);
          barrierState = "CLOSED";
        }
      } else if (desiredState == "WATCH") {
        setLed("YELLOW");
        digitalWrite(PIN_BUZZER, LOW);
        buzzerActive = false;
        localAlarmLatched = false;
      } else if (desiredState == "NORMAL") {
        setLed("GREEN");
        digitalWrite(PIN_BUZZER, LOW);
        buzzerActive = false;
        localAlarmLatched = false;
      }
    } else {
      Serial.println("ℹ [STATE] Trạng thái không đổi (" + desiredState + "), giữ nguyên thiết bị.");
    }
    return;
  }

  // 2. Nhận lệnh điều khiển trực tiếp
  if (topicStr == "landslide/node_bottom/cmd") {
    StaticJsonDocument<256> doc;
    DeserializationError error = deserializeJson(doc, message);
    if (!error) {
      handleCommand(doc.as<JsonObject>());
    }
  }
}

// ----------------- XỬ LÝ LỆNH ĐIỀU KHIỂN & PHẢN HỒI ACK -----------------
void handleCommand(JsonObject doc) {
  const char* cmdId = doc["cmd_id"];
  const char* action = doc["action"];
  if (!cmdId || !action) return;

  bool ok = true;
  String msg = "";

  if (strcmp(action, "barrier_close") == 0) {
    barrierServo.write(BARRIER_ANGLE_CLOSED);
    barrierState = "CLOSED";
    msg = "Đã hạ barie đóng đường an toàn";
  } else if (strcmp(action, "barrier_open") == 0) {
    barrierServo.write(BARRIER_ANGLE_OPEN);
    barrierState = "OPEN";
    localAlarmLatched = false;
    msg = "Đã mở barie cho xe lưu thông";
  } else if (strcmp(action, "buzzer_on") == 0) {
    digitalWrite(PIN_BUZZER, HIGH);
    buzzerActive = true;
    msg = "Đã bật còi báo động";
  } else if (strcmp(action, "buzzer_mute") == 0 || strcmp(action, "buzzer_off") == 0) {
    digitalWrite(PIN_BUZZER, LOW);
    buzzerActive = false;
    msg = "Đã tắt còi báo động";
  } else if (strcmp(action, "set_led") == 0) {
    const char* val = doc["value"];
    if (val) {
      setLed(String(val));
      msg = "Đã chọn đèn LED: " + String(val);
    } else {
      msg = "Giá trị LED không hợp lệ";
    }
  } else if (strcmp(action, "reset_alarm") == 0) {
    barrierServo.write(BARRIER_ANGLE_OPEN);
    barrierState = "OPEN";
    digitalWrite(PIN_BUZZER, LOW);
    buzzerActive = false;
    localAlarmLatched = false;
    setLed("GREEN");
    lastSystemState = "NORMAL";
    msg = "Đã giải phóng chốt an toàn, mở lại barie";
  } else if (strcmp(action, "set_led_test") == 0) {
    digitalWrite(PIN_LED_GREEN, HIGH);
    digitalWrite(PIN_LED_YELLOW, HIGH);
    digitalWrite(PIN_LED_RED, HIGH);
    digitalWrite(PIN_LED_ONBOARD, LOW);
    digitalWrite(PIN_BUZZER, HIGH);
    delay(400);
    digitalWrite(PIN_BUZZER, LOW);
    digitalWrite(PIN_LED_ONBOARD, HIGH);
    setLed(currentLedState != "OFF" ? currentLedState : "GREEN");
    msg = "Test LED và Còi thành công";
  } else if (strcmp(action, "set_mode") == 0) {
    const char* val = doc["value"];
    controlMode = (val && strcmp(val, "MANUAL") == 0) ? "MANUAL" : "AUTO";
    msg = "Chế độ chuyển sang: " + controlMode;
  } else {
    ok = false;
    msg = "Lệnh không hỗ trợ";
  }

  sendAck(cmdId, ok, msg.c_str());
}

// ----------------- GỬI PHẢN HỒI XÁC NHẬN (CMD_ACK) -----------------
void sendAck(const char* cmdId, bool ok, const char* msg) {
  StaticJsonDocument<256> doc;
  doc["cmd_id"] = cmdId;
  doc["ok"] = ok;
  doc["msg"] = msg;

  JsonObject stateObj = doc.createNestedObject("state");
  stateObj["barrier"] = barrierState;
  stateObj["buzzer"] = buzzerActive;
  stateObj["led"] = currentLedState;

  char buffer[256];
  serializeJson(doc, buffer);
  mqttClient.publish("landslide/node_bottom/cmd_ack", buffer, 1);
  Serial.print("Sent ACK: ");
  Serial.println(buffer);
}

// ----------------- ĐIỀU KHIỂN CỤM ĐÈN LED -----------------
void setLed(String color) {
  currentLedState = color;
  digitalWrite(PIN_LED_GREEN, color == "GREEN" ? HIGH : LOW);
  digitalWrite(PIN_LED_YELLOW, color == "YELLOW" ? HIGH : LOW);
  digitalWrite(PIN_LED_RED, color == "RED" ? HIGH : LOW);
  // Đèn onboard tích hợp trên bo NodeMCU (GPIO2 / D4, active-LOW):
  // Nháy sáng khi có báo động RED / YELLOW hoặc khi thao tác điều khiển
  digitalWrite(PIN_LED_ONBOARD, (color == "RED" || color == "YELLOW") ? LOW : HIGH);
}

// ----------------- ĐỌC ĐỘ ẨM ĐẤT CHÂN DỐC -----------------
float readSoilMoisture() {
  int raw = analogRead(PIN_SOIL_ADC);
  const int DRY_RAW = 1000;
  const int WET_RAW = 350;
  float pct = (float)(DRY_RAW - raw) / (float)(DRY_RAW - WET_RAW) * 100.0;
  return constrain(pct, 0.0, 100.0);
}
