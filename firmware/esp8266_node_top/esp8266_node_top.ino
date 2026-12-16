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
const char* WIFI_SSID     = "";          // Tên Wi-Fi
const char* WIFI_PASS     = "";      // Mật khẩu Wi-Fi
const char* MQTT_SERVER   = "192.168.2.103";            // IP LAN của máy tính chạy server
const int   MQTT_PORT     = 1883;
const char* MQTT_USER     = "iot_user";
const char* MQTT_PASSWORD = "iot_secure_pass2026";
const char* CLIENT_ID     = "esp8266_node_top";

// ----------------- ĐỊNH NGHĨA CHÂN CẢM BIẾN -----------------
#define PIN_SOIL_ADC      A0
#define PIN_RAIN_DO       14  // Chân D5 (GPIO14) nhận tín hiệu mưa từ DO
#define PIN_LED_ONBOARD   2   // Chân D4 (GPIO2) - Đèn LED xanh trên bo NodeMCU nháy báo hiệu gửi tin

// Mốc ADC thử nghiệm; hiệu chuẩn riêng cho từng đầu dò khi cần.
const int DRY_RAW = 1000;
const int WET_RAW = 350;
const unsigned long TELEMETRY_INTERVAL = 2000; // 2 giây

WiFiClient espClient;
PubSubClient mqttClient(espClient);
WiFiEventHandler wifiDisconnectedHandler;

unsigned long lastTelemetryTime = 0;
int soilRaw = 0;

void setupWiFi();
void reconnectMQTT();
float readSoilMoisture();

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
  unsigned long now;

  if (WiFi.status() == WL_CONNECTED) {
    if (!mqttClient.connected()) {
      reconnectMQTT();
    }
    mqttClient.loop();
  }

  now = millis();
  if (now - lastTelemetryTime >= TELEMETRY_INTERVAL) {
    float soilTop;
    int rainDoLevel;
    bool rainWet;
    long rssi;

    lastTelemetryTime = now;

    soilTop = readSoilMoisture();
    rainDoLevel = digitalRead(PIN_RAIN_DO);
    rainWet = rainDoLevel == LOW; // DO active-low
    Serial.printf("[RAIN DEBUG] D5=%s -> rain_wet=%s (LOW=wet, HIGH=dry)\n",
                  rainDoLevel == LOW ? "LOW (0)" : "HIGH (1)", rainWet ? "true" : "false");
    rssi = WiFi.RSSI();

    if (mqttClient.connected()) {
      StaticJsonDocument<192> doc;
      char buffer[192];
      doc["uptime_sec"] = (uint32_t)(now / 1000);
      doc["rain_wet"] = rainWet;
      doc["soil_top"] = serialized(String(soilTop, 1));
      doc["soil_top_raw"] = soilRaw;
      doc["rssi"] = rssi;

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
  int retries = 0;
  int networkCount;
  bool targetFound = false;

  Serial.print("Đang kết nối Wi-Fi: ");
  Serial.println(WIFI_SSID);
  Serial.printf("[WIFI DEBUG] node_top diagnostic; password length=%u (value hidden)\n",
                (unsigned int)strlen(WIFI_PASS));
  WiFi.mode(WIFI_STA);
  wifiDisconnectedHandler = WiFi.onStationModeDisconnected([](const WiFiEventStationModeDisconnected &event) {
    Serial.printf("[WIFI DEBUG] disconnected reason=%u\n", (unsigned int)event.reason);
  });
  networkCount = WiFi.scanNetworks();
  for (int index = 0; index < networkCount; index++) {
    if (WiFi.SSID(index) == WIFI_SSID) {
      targetFound = true;
      Serial.printf("[WIFI DEBUG] target found; RSSI=%d dBm; channel=%d; security=%d\n",
                    WiFi.RSSI(index), WiFi.channel(index), (int)WiFi.encryptionType(index));
    }
  }
  if (networkCount < 0) {
    Serial.printf("[WIFI DEBUG] scan failed; result=%d\n", networkCount);
  } else if (!targetFound) {
    Serial.println("[WIFI DEBUG] target SSID not found in this scan.");
  }
  WiFi.scanDelete();
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  while (WiFi.status() != WL_CONNECTED && retries < 25) {
    delay(500);
    Serial.print(".");
    retries++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\n✔ Wi-Fi Node Top đã kết nối! IP: " + WiFi.localIP().toString());
  } else {
    Serial.printf("[WIFI DEBUG] connection status=%d\n", (int)WiFi.status());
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
  int raw;
  float pct;

  raw = analogRead(PIN_SOIL_ADC);
  soilRaw = raw;
  pct = (float)(DRY_RAW - raw) / (float)(DRY_RAW - WET_RAW) * 100.0;
  return constrain(pct, 0.0, 100.0);
}
