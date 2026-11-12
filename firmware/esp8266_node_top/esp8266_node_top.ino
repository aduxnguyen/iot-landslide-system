/**
 * ====================================================================================
 * ĐỒ ÁN MÔN HỌC: IOT VÀ ỨNG DỤNG - ĐỀ XUẤT HỆ THỐNG CẢNH BÁO SẠT LỞ ĐẤT DO MƯA
 * MÃ NGUỒN VI ĐIỀU KHIỂN: ESP8266 NODE ĐỈNH DỐC (node_top)
 * 
 * Linh kiện kết nối:
 * 1. Cảm biến độ ẩm đất #1 (Đỉnh dốc):
 *    - VCC -> 3V3
 *    - GND -> GND
 *    - AO  -> Chân A0 của ESP8266
 * 2. Cảm biến mưa (Tấm bản đồng MH-RD + module so sánh):
 *    - VCC -> 3V3
 *    - GND -> GND
 *    - DO  -> Chân D5 (GPIO14) của ESP8266
 * 
 * Chu kỳ gửi: 2 giây / lần lên topic 'landslide/node_top/telemetry'
 * ====================================================================================
 */

#include <ESP8266WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

// ----------------- CẤU HÌNH WI-FI & MQTT BROKER -----------------
const char* WIFI_SSID     = "Nha tro vui ve";          // Tên Wi-Fi
const char* WIFI_PASS     = "nhatrovuive";      // Mật khẩu Wi-Fi
const char* MQTT_SERVER   = "192.168.1.226";            // IP LAN của máy tính chạy server
const int   MQTT_PORT     = 1883;
const char* MQTT_USER     = "iot_user";
const char* MQTT_PASSWORD = "iot_secure_pass2026";
const char* CLIENT_ID     = "esp8266_node_top";

// ----------------- ĐỊNH NGHĨA CHÂN CẢM BIẾN -----------------
#define PIN_SOIL_ADC      A0
#define PIN_RAIN_DO       14  // Chân D5 (GPIO14) nhận tín hiệu mưa từ DO
#define PIN_LED_ONBOARD   2   // Chân D4 (GPIO2) - Đèn LED xanh trên bo NodeMCU nháy báo hiệu gửi tin

WiFiClient espClient;
PubSubClient mqttClient(espClient);

unsigned long lastTelemetryTime = 0;
const unsigned long TELEMETRY_INTERVAL = 2000; // 2 giây

void setupWiFi();
void reconnectMQTT();
float readSoilMoisture();
float readRainStep();

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n--- Khởi động ESP8266 Node Top (Đỉnh dốc) ---");

  pinMode(PIN_RAIN_DO, INPUT_PULLUP);
  pinMode(PIN_LED_ONBOARD, OUTPUT);
  digitalWrite(PIN_LED_ONBOARD, HIGH); // Tắt đèn onboard ban đầu (Active-LOW)

  setupWiFi();
  mqttClient.setServer(MQTT_SERVER, MQTT_PORT);
  mqttClient.setBufferSize(512);
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqttClient.connected()) {
      reconnectMQTT();
    }
    mqttClient.loop();
  }

  unsigned long now = millis();
  if (now - lastTelemetryTime >= TELEMETRY_INTERVAL) {
    lastTelemetryTime = now;

    float soilTop = readSoilMoisture();
    float rainStep = readRainStep();
    long rssi = WiFi.RSSI();

    if (mqttClient.connected()) {
      StaticJsonDocument<192> doc;
      doc["ts"] = (uint32_t)(now / 1000);
      doc["rain_mm_step"] = serialized(String(rainStep, 2));
      doc["soil_top"] = serialized(String(soilTop, 1));
      doc["rssi"] = rssi;

      char buffer[192];
      serializeJson(doc, buffer);
      mqttClient.publish("landslide/node_top/telemetry", buffer, false);

      // Nháy nhẹ đèn xanh onboard 60ms để báo hiệu gửi tin thành công
      digitalWrite(PIN_LED_ONBOARD, LOW);
      delay(60);
      digitalWrite(PIN_LED_ONBOARD, HIGH);

      Serial.print("[Node Top] Sent: ");
      Serial.println(buffer);
    }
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
    Serial.println("\n✔ Wi-Fi Node Top đã kết nối! IP: " + WiFi.localIP().toString());
  } else {
    Serial.println("\n⚠ Không kết nối được Wi-Fi. Đang thử lại...");
  }
}

// ----------------- KẾT NỐI MQTT BROKER -----------------
void reconnectMQTT() {
  static unsigned long lastAttempt = 0;
  if (millis() - lastAttempt < 3000) return;
  lastAttempt = millis();

  Serial.print("Đang kết nối MQTT Mosquitto...");
  // Cấu hình Last Will: nếu mất mạng đột ngột, Broker tự động publish 'offline'
  if (mqttClient.connect(CLIENT_ID, MQTT_USER, MQTT_PASSWORD, "landslide/node_top/status", 1, true, "offline")) {
    Serial.println(" Thành công!");
    mqttClient.publish("landslide/node_top/status", "online", true);
  } else {
    Serial.print(" Thất bại, rc=");
    Serial.println(mqttClient.state());
  }
}

// ----------------- ĐỌC ĐỘ ẨM ĐẤT TRÊN ĐỈNH -----------------
float readSoilMoisture() {
  int raw = analogRead(PIN_SOIL_ADC);
  // Cảm biến trở kháng: Ngoài không khí ~ 1024, Cắm nước ~ 300-400
  const int DRY_RAW = 1000;
  const int WET_RAW = 350;
  float pct = (float)(DRY_RAW - raw) / (float)(DRY_RAW - WET_RAW) * 100.0;
  return constrain(pct, 0.0, 100.0);
}

// ----------------- ĐỌC CẢM BIẾN MƯA TẤM BẢN ĐỒNG -----------------
float readRainStep() {
  // Cảm biến mưa MH-RD: Khi có giọt nước, chân DO ở mức LOW
  int rainDetected = digitalRead(PIN_RAIN_DO);
  if (rainDetected == LOW) {
    // Có nước rơi trên tấm cảm biến -> mô phỏng lượng mưa rơi ~0.35 mm trong chu kỳ 2s
    return 0.35;
  }
  return 0.0; // Trời khô ráo, không có mưa
}
