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
const char* WIFI_SSID     = "";          // Tên Wi-Fi
const char* WIFI_PASS     = "";      // Mật khẩu Wi-Fi
const char* MQTT_SERVER   = "192.168.2.103";            // IP LAN của máy tính chạy server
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
const unsigned long LOCAL_TILT_PERSISTENCE_MS = 3000;
const int MPU_CALIBRATION_SAMPLES = 100;
const unsigned long MPU_CALIBRATION_INTERVAL_MS = 20;
const float MPU_CALIBRATION_MAX_RANGE_DEG = 1.0;
const int MPU_READING_SAMPLES = 8;
const unsigned long MPU_SAMPLE_INTERVAL_MS = 5;
const uint8_t MPU_ADDR = 0x68;
const unsigned long TELEMETRY_INTERVAL = 2000; // 2 giây
const int DRY_RAW = 1000;
const int WET_RAW = 350;
const uint8_t MPU_SETTINGS[][2] = {
  {0x6B, 0x01}, {0x1A, 0x04}, {0x19, 0x04}, {0x1C, 0x00}
};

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
bool localMovementActive = false;
float recoveryTiltThreshold = 1.5;
unsigned long recoveryDurationMs = 10000;
bool tiltRecovering = false;
unsigned long tiltRecoverySince = 0;
String lastSystemState = "NORMAL";

// Trạng thái cảm biến MPU6050
bool mpuAvailable = false;
const char* mpuReadError = "none";
int mpuReadDetail = 0;
float zeroTiltX = 0.0;
float zeroTiltY = 0.0;
bool tiltExceeding = false;
unsigned long tiltExceedSince = 0;

unsigned long lastTelemetryTime = 0;
int soilRaw = 0;

void setupWiFi();
void reconnectMQTT();
void mqttCallback(char* topic, byte* payload, unsigned int length);
void setLed(String color);
void checkMPU6050();
bool readMPU6050(float &tiltX, float &tiltY, float &tiltDelta);
bool calibrateMPU6050();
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
  if (mpuAvailable) {
    while (!calibrateMPU6050()) {
      Serial.println("[MPU] Chưa lấy được mốc ổn định. Giữ cảm biến đứng yên để thử lại.");
      delay(500);
    }
  }

  // Kết nối Wi-Fi & MQTT
  setupWiFi();
  mqttClient.setServer(MQTT_SERVER, MQTT_PORT);
  mqttClient.setBufferSize(512);
  mqttClient.setCallback(mqttCallback);
}

void loop() {
  float tiltX = 0, tiltY = 0, tiltDelta = 0;
  bool tiltValid;
  float soilMoisture;
  unsigned long now;

  if (WiFi.status() == WL_CONNECTED) {
    if (!mqttClient.connected()) {
      reconnectMQTT();
    }
    mqttClient.loop();
  }

  // Đọc dữ liệu cảm biến
  tiltValid = readMPU6050(tiltX, tiltY, tiltDelta);
  soilMoisture = readSoilMoisture();

  // ----------------- CƠ CHẾ AN TOÀN TẠI CHỖ (LOCAL FAILSAFE) -----------------
  now = millis();
  if (tiltValid && tiltDelta >= LOCAL_TILT_FAILSAFE_THRESHOLD) {
    if (!tiltExceeding) {
      tiltExceeding = true;
      tiltExceedSince = now;
    }
  } else {
    tiltExceeding = false;
  }
  if (tiltExceeding && now - tiltExceedSince >= LOCAL_TILT_PERSISTENCE_MS) {
    if (!localMovementActive) {
      setLed("RED");
      digitalWrite(PIN_BUZZER, HIGH);
      buzzerActive = true;
      if (controlMode == "AUTO") {
        barrierServo.write(BARRIER_ANGLE_CLOSED);
        barrierState = "CLOSED";
      }
      localAlarmLatched = true;
      localMovementActive = true;
      lastSystemState = "MOVEMENT";
      Serial.println("[EDGE FAILSAFE] Góc lệch khỏi mốc >= 2.5 độ duy trì 3 giây. Giữ cảnh báo chuyển động.");
    }
  }

  if (tiltValid && tiltDelta < recoveryTiltThreshold) {
    if (!tiltRecovering) {
      tiltRecovering = true;
      tiltRecoverySince = now;
    }
  } else {
    tiltRecovering = false;
  }
  if (localMovementActive && tiltRecovering && now - tiltRecoverySince >= recoveryDurationMs) {
    localMovementActive = false;
    digitalWrite(PIN_BUZZER, LOW);
    buzzerActive = false;
    lastSystemState = "NORMAL";
    setLed("GREEN");
    Serial.println("[MPU] Góc đã ổn định. Tắt cảnh báo, giữ barie chờ xác nhận mở.");
  }

  // ----------------- GỬI DỮ LIỆU ĐỊNH KỲ 2 GIÂY -----------------
  if (now - lastTelemetryTime >= TELEMETRY_INTERVAL) {
    lastTelemetryTime = now;

    if (mqttClient.connected()) {
      StaticJsonDocument<384> doc;
      char buffer[384];
      bool sentOk;
      doc["uptime_sec"] = (uint32_t)(now / 1000);
      doc["soil_bottom"] = serialized(String(soilMoisture, 1));
      doc["soil_bottom_raw"] = soilRaw;
      if (tiltValid) {
        doc["tilt_x"] = serialized(String(tiltX, 2));
        doc["tilt_y"] = serialized(String(tiltY, 2));
        doc["tilt_delta"] = serialized(String(tiltDelta, 2));
      } else {
        doc["tilt_x"] = nullptr;
        doc["tilt_y"] = nullptr;
        doc["tilt_delta"] = nullptr;
      }
      doc["state_local"] = localMovementActive ? "MOVEMENT" : lastSystemState;
      doc["barrier"] = barrierState;
      doc["barrier_latched"] = localAlarmLatched;
      doc["buzzer"] = buzzerActive;
      doc["led"] = currentLedState;
      doc["rssi"] = WiFi.RSSI();

      serializeJson(doc, buffer);
      sentOk = mqttClient.publish("landslide/node_bottom/telemetry", buffer, false);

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
  byte error;

  Wire.beginTransmission(MPU_ADDR);
  error = Wire.endTransmission();
  if (error == 0) {
    // PLL clock, 21 Hz accelerometer low-pass filter, 200 Hz sampling, +/-2 g.
    // MPU-6050 Register Map, registers 0x6B, 0x1A, 0x19, 0x1C.
    for (const auto &setting : MPU_SETTINGS) {
      bool configured = false;
      while (!configured) {
        uint8_t configError;

        Wire.beginTransmission(MPU_ADDR);
        Wire.write(setting[0]);
        Wire.write(setting[1]);
        configError = Wire.endTransmission(true);
        configured = configError == 0;
        if (configured) break;
        Serial.printf("[MPU DEBUG] config register=0x%02X, I2C error=%u\n", setting[0], configError);
        Serial.println("[MPU] Lỗi cấu hình I2C. Kiểm tra kết nối và khởi động lại.");
        delay(500);
      }
    }
    mpuAvailable = true;
    Serial.println("[MPU] Chờ cảm biến ổn định 2 giây trước khi lấy mốc...");
    delay(2000);
    Serial.println("✔ Đã tìm thấy cảm biến MPU6050 trên chân I2C (D1/D2)!");
  } else {
    mpuAvailable = false;
    Serial.printf("[MPU DEBUG] address=0x68, I2C error=%u (SDA=D2, SCL=D1)\n", error);
    Wire.beginTransmission(0x69);
    if (Wire.endTransmission() == 0) {
      Serial.println("[MPU DEBUG] Device responds at 0x69; check AD0 (firmware uses 0x68).");
    }
    Serial.println("ℹ Chưa cắm MPU6050 -> Kích hoạt chế độ test mô phỏng.");
    Serial.println("👉 MẸO TEST: Bạn có thể BẤM GIỮ NÚT 'FLASH' trên bo mạch để giả lập sạt lở!");
  }
}

// ----------------- ĐỌC GÓC NGHIÊNG / GIA TỐC MPU6050 -----------------
bool readMPU6050(float &tiltX, float &tiltY, float &tiltDelta) {
  int32_t sumX = 0, sumY = 0, sumZ = 0;
  float fx, fy, fz;

  mpuReadError = "none";
  mpuReadDetail = 0;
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
    return true;
  }

  for (int sample = 0; sample < MPU_READING_SAMPLES; sample++) {
    uint8_t readError;
    size_t bytesRead;
    uint8_t bytes[6];
    int16_t ax, ay, az;

    Wire.beginTransmission(MPU_ADDR);
    Wire.write(0x3B);
    readError = Wire.endTransmission(false);
    if (readError != 0) {
      mpuReadError = "I2C register select failed";
      mpuReadDetail = readError;
      return false;
    }
    bytesRead = Wire.requestFrom((uint8_t)MPU_ADDR, (size_t)6);
    if (bytesRead != 6) {
      mpuReadError = "I2C incomplete read; expected 6 bytes";
      mpuReadDetail = bytesRead;
      return false;
    }
    for (int index = 0; index < 6; index++) bytes[index] = Wire.read();
    ax = (int16_t)(((uint16_t)bytes[0] << 8) | bytes[1]);
    ay = (int16_t)(((uint16_t)bytes[2] << 8) | bytes[3]);
    az = (int16_t)(((uint16_t)bytes[4] << 8) | bytes[5]);
    if (ax == 0 && ay == 0 && az == 0) {
      mpuReadError = "accelerometer XYZ all zero";
      return false;
    }
    sumX += ax;
    sumY += ay;
    sumZ += az;
    delay(MPU_SAMPLE_INTERVAL_MS);
  }
  if (sumX == 0 && sumY == 0 && sumZ == 0) {
    mpuReadError = "averaged accelerometer XYZ all zero";
    return false;
  }
  fx = (float)sumX / MPU_READING_SAMPLES / 16384.0;
  fy = (float)sumY / MPU_READING_SAMPLES / 16384.0;
  fz = (float)sumZ / MPU_READING_SAMPLES / 16384.0;
  tiltX = atan2(fy, sqrt(fx * fx + fz * fz)) * 180.0 / PI - zeroTiltX;
  tiltY = atan2(-fx, sqrt(fy * fy + fz * fz)) * 180.0 / PI - zeroTiltY;
  tiltDelta = sqrt(tiltX * tiltX + tiltY * tiltY);
  return true;
}

bool calibrateMPU6050() {
  float sumX = 0, sumY = 0;
  float minX = 0, maxX = 0, minY = 0, maxY = 0;

  Serial.println("[MPU] Giữ cảm biến đứng yên khoảng 6 giây để lấy góc mốc...");
  for (int sample = 0; sample < MPU_CALIBRATION_SAMPLES; sample++) {
    float x = 0, y = 0, delta = 0;
    if (!readMPU6050(x, y, delta)) {
      Serial.printf("[MPU DEBUG] calibration sample=%d: %s; detail=%d\n",
                    sample, mpuReadError, mpuReadDetail);
      return false;
    }
    if (sample == 0) {
      minX = maxX = x;
      minY = maxY = y;
    }
    minX = min(minX, x);
    maxX = max(maxX, x);
    minY = min(minY, y);
    maxY = max(maxY, y);
    if (maxX - minX > MPU_CALIBRATION_MAX_RANGE_DEG ||
        maxY - minY > MPU_CALIBRATION_MAX_RANGE_DEG) {
      Serial.printf("[MPU DEBUG] unstable sample=%d: rangeX=%.2f, rangeY=%.2f, limit=%.2f deg\n",
                    sample, maxX - minX, maxY - minY, MPU_CALIBRATION_MAX_RANGE_DEG);
      return false;
    }
    sumX += x;
    sumY += y;
    delay(MPU_CALIBRATION_INTERVAL_MS);
  }
  zeroTiltX = sumX / MPU_CALIBRATION_SAMPLES;
  zeroTiltY = sumY / MPU_CALIBRATION_SAMPLES;
  Serial.printf("[MPU] Đã lấy mốc X=%.2f, Y=%.2f độ. Các góc gửi đi là độ lệch khỏi mốc.\n",
                zeroTiltX, zeroTiltY);
  return true;
}

// ----------------- KẾT NỐI WI-FI -----------------
void setupWiFi() {
  int retries = 0;

  Serial.print("Đang kết nối Wi-Fi: ");
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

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
  String topicStr;

  memcpy(message, payload, length);
  message[length] = '\0';

  topicStr = String(topic);

  // 1. Nhận trạng thái toàn hệ thống từ Backend
  if (topicStr == "landslide/node_bottom/state") {
    String desiredState = String(message);
    if (message[0] == '{') {
      StaticJsonDocument<256> stateDoc;
      float threshold;
      float durationSec;

      if (deserializeJson(stateDoc, message)) return;
      desiredState = stateDoc["state"] | "";
      threshold = stateDoc["recovery_tilt_threshold"] | recoveryTiltThreshold;
      durationSec = stateDoc["recovery_duration_sec"] | (recoveryDurationMs / 1000.0);
      if (threshold > 0 && threshold < LOCAL_TILT_FAILSAFE_THRESHOLD &&
          durationSec > 0 && durationSec <= 4294967) {
        recoveryTiltThreshold = threshold;
        recoveryDurationMs = (unsigned long)(durationSec * 1000);
      }
      if (stateDoc["barrier_latched"] == true) {
        localAlarmLatched = true;
        if (controlMode == "AUTO") {
          barrierServo.write(BARRIER_ANGLE_CLOSED);
          barrierState = "CLOSED";
        }
      }
    }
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
        localMovementActive = true;
        if (controlMode == "AUTO") {
          barrierServo.write(BARRIER_ANGLE_CLOSED);
          barrierState = "CLOSED";
        }
      } else if (desiredState == "WATCH") {
        setLed("YELLOW");
        digitalWrite(PIN_BUZZER, LOW);
        buzzerActive = false;
        localMovementActive = false;
      } else if (desiredState == "NORMAL") {
        setLed("GREEN");
        digitalWrite(PIN_BUZZER, LOW);
        buzzerActive = false;
        localMovementActive = false;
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
  bool ok = true;
  String msg = "";

  if (!cmdId || !action) return;

  if (strcmp(action, "barrier_close") == 0) {
    barrierServo.write(BARRIER_ANGLE_CLOSED);
    barrierState = "CLOSED";
    msg = "Đã hạ barie đóng đường an toàn";
  } else if (strcmp(action, "barrier_open") == 0) {
    barrierServo.write(BARRIER_ANGLE_OPEN);
    barrierState = "OPEN";
    localAlarmLatched = false;
    localMovementActive = false;
    tiltExceeding = false;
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
    localMovementActive = false;
    tiltExceeding = false;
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
  JsonObject stateObj;
  char buffer[256];

  doc["cmd_id"] = cmdId;
  doc["ok"] = ok;
  doc["msg"] = msg;

  stateObj = doc.createNestedObject("state");
  stateObj["barrier"] = barrierState;
  stateObj["buzzer"] = buzzerActive;
  stateObj["led"] = currentLedState;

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
  int raw;
  float pct;

  raw = analogRead(PIN_SOIL_ADC);
  soilRaw = raw;
  pct = (float)(DRY_RAW - raw) / (float)(DRY_RAW - WET_RAW) * 100.0;
  return constrain(pct, 0.0, 100.0);
}
