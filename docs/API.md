# Tài Liệu REST API & WebSocket Events

Toàn bộ hệ thống giao tiếp qua cổng `3000` được điều phối bởi Nginx Reverse Proxy.
- REST Base URL: `/api`
- WebSocket Endpoint: `/ws?token=<JWT_TOKEN>`

---

## 1. Xác Thực & Người Dùng (`/api/auth`)

| Endpoint | Method | Quyền | Mô tả |
| :--- | :---: | :---: | :--- |
| `/api/auth/login` | POST | Public | Đăng nhập lấy access_token + refresh_token trong cookie |
| `/api/auth/refresh` | POST | Public | Lấy access_token mới từ refresh_token |
| `/api/auth/me` | GET | Token | Lấy thông tin user đăng nhập |
| `/api/auth/change-password` | POST | Token | Đổi mật khẩu tài khoản |
| `/api/auth/logout` | POST | Token | Đăng xuất |

---

## 2. Dữ Liệu Cảm Biến Telemetry (`/api/telemetry`)

| Endpoint | Method | Quyền | Mô tả |
| :--- | :---: | :---: | :--- |
| `/api/telemetry/latest` | GET | Token | Snapshot dữ liệu mới nhất, trạng thái 2 node, barie, còi, tấm YL-83 ướt/khô |
| `/api/telemetry/history` | GET | Token | Chuỗi thời gian (`?range=5m`, `1h`, `24h`) kèm các mốc đổi trạng thái |
| `/api/telemetry/export` | GET | Token | Xuất tệp CSV dữ liệu thô |

---

## 3. Lệnh Điều Khiển Từ Xa (`/api/control`)

*Lưu ý: Mọi lệnh điều khiển bắt buộc quyền **Admin**. Kiểm tra nghiêm ngặt tại Backend.*

### Trường telemetry từ thiết bị

- Node Top gửi `rain_wet` là boolean (`true` nếu DO ở mức LOW, `false` nếu DO ở mức HIGH).
- Hai node gửi thêm `soil_top_raw` và `soil_bottom_raw` tương ứng, là ADC 0–1023. Firmware cũ thiếu trường này vẫn dùng được, API trả `null`. ADC thô được lưu trong SQLite và xuất trong CSV để hiệu chuẩn từng đầu dò.
- Hai ESP gửi `uptime_sec` là số giây từ lúc khởi động. Backend ghi `ts` là Unix timestamp (giây UTC) lúc nhận bản tin MQTT, kể cả với firmware cũ gửi uptime trong trường `ts`.
- Khi có MPU6050 thật, Node Bottom cấu hình lọc gia tốc 21 Hz và chu kỳ lấy mẫu 5 ms, chờ ổn định 2 giây rồi lấy mốc. Mỗi lần đo lấy trung bình 8 mẫu gia tốc, cách nhau 5 ms. Việc lấy mốc gồm 100 lần đo và nghỉ thêm 20 ms giữa các lần, kéo dài khoảng 6 giây. Giữ cảm biến đứng yên cho đến thông báo đã lấy mốc. Nếu đọc lỗi hoặc biên độ X/Y vượt 1 độ trong cửa sổ lấy mốc, ESP thử lại trước khi kết nối Wi-Fi. Góc X/Y trong telemetry là độ lệch khỏi mốc, `tilt_delta` là độ lớn tổng hợp. Mốc chỉ lưu trong RAM cho lượt thử.
- Cảnh báo tại chỗ yêu cầu độ lệch từ 2,5 độ duy trì liên tục ít nhất 3 giây. Mẫu dưới ngưỡng hoặc đọc lỗi sẽ ngắt thời gian xác nhận. Backend Proposed mặc định xác nhận sau 3 giây, giữ ngưỡng góc và EMA theo cấu hình hiện tại, chỉ xác nhận chuyển động trên mẫu MPU hợp lệ. Khi I²C đọc lỗi, các góc được gửi `null`. Chế độ thử bằng nút FLASH khi thiếu MPU được giữ lại.
- Cảnh báo `MOVEMENT` tự kết thúc khi cả góc mới nhất và EMA dưới `movement_clear_tilt_threshold` trong `movement_clear_duration_sec`. Giá trị thử mặc định là 1,5 độ và 10 giây. Thuật toán quay về NORMAL hoặc WATCH theo điều kiện cảm biến đang có, tắt còi, giữ chốt barie. Lịch sử chuyển động vẫn được lưu.
- `is_latched` và tên tường minh `barrier_latched` trong API chỉ chốt barie. NORMAL có thể đi cùng `barrier_latched: true`, nghĩa là góc đã phục hồi nhưng barie chờ xác nhận mở. Các cột cũ được giữ tương thích.
- `reset_alarm` hoặc `barrier_open` sau phục hồi là thao tác xác nhận mở barie. Backend chỉ giải phóng chốt sau ACK thành công. Điều kiện mở sử dụng cùng vùng phục hồi, với mẫu MPU cuối không quá 10 giây. Mốc MPU lấy lúc khởi động được giữ nguyên. Lựa chọn `force: true` vẫn là ghi đè có xác nhận của người vận hành.
- Topic retained `landslide/node_bottom/state` dùng JSON gồm `state`, `barrier_latched`, `recovery_tilt_threshold`, `recovery_duration_sec`. Firmware Bottom và simulator nhận được cả JSON mới và chuỗi trạng thái cũ. Khi nhận NORMAL/WATCH, chúng tắt cảnh báo nhưng không tự mở barie. Firmware Bottom cần nạp lại để nhận giao thức mới.

### WATCH với hai lớp đất

- `soil_top` là lớp nông, `soil_bottom` là lớp sâu. Mỗi giá trị được lọc EMA khi node tương ứng gửi mẫu mới, với mẫu cuối của mỗi lớp không quá 10 giây.
- Mẫu đầu tiên của từng lớp là mức tham chiếu quan sát. Một lớp được ghi nhận đã phản ứng khi EMA đạt mức cao, hoặc tăng đủ so với tham chiếu và có xu hướng tăng đủ rõ trong cửa sổ thời gian. Phản ứng được giữ qua các đoạn chững và dao động nhỏ bằng khoảng nhả độ ẩm.
- WATCH được xác nhận khi cả hai lớp phản ứng và có lịch sử tấm YL-83 ướt gần đây. Hai lớp cùng vượt mức ẩm cao cũng đủ tạo điều kiện WATCH khi tấm đang khô hoặc thiếu trạng thái. Lịch sử tấm ướt không được diễn giải thành lượng mưa hoặc thời gian mưa.
- Cấu hình thử ban đầu gồm mức cao lớp nông 65%, lớp sâu 60%, mức tăng 10 điểm phần trăm, xu hướng 1,5 điểm phần trăm/phút trong cửa sổ 60 giây, khoảng nhả 5 điểm phần trăm, xác nhận WATCH 10 giây và xác nhận cả hai lớp giảm ẩm 20 giây. Cửa sổ nhớ tấm ướt là 300 giây. Chọn lại các giá trị này bằng dữ liệu đất thật.
- Khi đã WATCH, tấm YL-83 khô hoặc hết cửa sổ nhớ ướt sẽ không tự xóa điều kiện đất ẩm còn duy trì. Thiếu mẫu một lớp cũng không làm WATCH tự biến mất.
- Snapshot có xu hướng và mức tăng của từng lớp, độ trễ phản ứng quan sát `soil_response_lag_sec`, trạng thái chờ xác nhận và độ mới của mẫu. Độ trễ là khoảng cách giữa hai lần vượt điều kiện phản ứng, phụ thuộc chu kỳ đo và ngưỡng, chưa trực tiếp đo tốc độ nước thấm.
- Baseline dùng ngưỡng tức thời trên hai lớp và góc MPU, giữ các giá trị còn mới khi bản tin hai node xen kẽ. Cả hai thuật toán bỏ qua `rain_mm_step` cũ.

### Thử bằng giấy ướt

1. Khởi động backend và để hai đầu dò khô gửi dữ liệu ít nhất 10 giây trước khi làm ẩm. Giữ MPU đứng yên.
2. Làm ướt tấm YL-83, quấn giấy ẩm quanh hai nhánh kim loại đầu dò ESP số 1. Theo dõi mức tăng lớp nông.
3. Sau khoảng 10–20 giây, quấn giấy ẩm quanh đầu dò ESP số 2. Giữ hai đầu dò đủ ẩm. Khi đạt mức phản ứng, dashboard đếm thời gian xác nhận WATCH rồi bật LED vàng. WATCH giữ barie đang mở và còi tắt nếu chưa có chuyển động trước đó.
4. Để thử kết thúc WATCH, bỏ giấy ở cả hai đầu dò và để khô. EMA cần giảm khỏi vùng phản ứng, sau đó cả hai lớp duy trì điều kiện phục hồi 20 giây. Chỉ bỏ giấy chưa đảm bảo đầu dò đã khô.
5. ADC thô và chỉ số độ ẩm có thể dùng để chọn lại ngưỡng, nhưng thử giấy chưa xác nhận được khả năng cảnh báo sớm trên đất. Mốc ADC cố định 1000/350 trong firmware là mốc thử hiện có, cần hiệu chuẩn từng đầu dò bằng đất thực tế.
- REST và WebSocket dùng `rain_wet: null` cho mẫu không có trạng thái hợp lệ. Snapshot mới nhất cũng dùng `null` khi Node Top offline hoặc mẫu quá 10 giây. CSV dùng ô trống cho giá trị chưa biết.

### `POST /api/control/command`
Request Body:
```json
{
  "action": "barrier_close", // "barrier_close" | "barrier_open" | "buzzer_mute" | "reset_alarm" | "set_led_test" | "set_mode"
  "value": null,             // hoặc "AUTO" / "MANUAL" đối với set_mode
  "force": false             // true nếu người dùng cố ý ghi đè an toàn khi reset
}
```

Phản hồi thành công:
```json
{
  "ok": true,
  "cmd_id": "c1f71df8-8bc6-4b2a-a53d-275d27b9a572",
  "message": "Thiết bị đã thực thi và gửi phản hồi ACK thành công!",
  "state": { "barrier": "CLOSED", "buzzer": false }
}
```

Nếu thiết bị (ESP8266 node_bottom) offline:
```json
{
  "ok": false,
  "error": "ESP8266 chấp hành (node_bottom) đang OFFLINE! Không thể gửi lệnh điều khiển."
}
```

### `GET /api/control/history`
Lấy danh sách lịch sử lệnh, IP client gửi lệnh, trạng thái ACK và thời gian thực thi.

---

## 4. Cấu Hình & Hiệu Chuẩn Thuật Toán (`/api/config`)

| Endpoint | Method | Quyền | Mô tả |
| :--- | :---: | :---: | :--- |
| `/api/config` | GET | Token | Lấy danh sách toàn bộ tham số cấu hình |
| `/api/config` | PUT | Admin | Cập nhật tham số thuật toán (áp dụng ngay vào RAM) |
| `/api/config/reset` | POST | Admin | Khôi phục toàn bộ tham số về giá trị mặc định |
| `/api/config/scenario` | POST | Admin | Gắn nhãn kịch bản thử nghiệm: `dry`, `soaking`, `movement` |
| `/api/config/calibration/zero-tilt` | POST | Admin | Lấy góc X, Y hiện tại làm điểm 0 mốc chuẩn |

---

## 5. Sự Kiện & Báo Cáo So Sánh Thuật Toán (`/api/comparison`)

| Endpoint | Method | Quyền | Mô tả |
| :--- | :---: | :---: | :--- |
| `/api/comparison/summary` | GET | Token | Tỉ lệ cảnh báo sai (FAR), tổng số cảnh báo đúng/sai của Thuật toán A vs Baseline B |
| `/api/comparison/timeline` | GET | Token | Dòng thời gian chuyển đổi trạng thái của cả 2 thuật toán |
| `/api/comparison/label` | PUT | Admin | Gán nhãn đánh giá sự kiện là True Alarm (1) hoặc False Alarm (0) |
| `/api/comparison/export` | GET | Token | Tải file CSV báo cáo so sánh phục vụ viết slide/báo cáo |

---

## 6. WebSocket Protocol (`/ws?token=<JWT>`)

### Kết nối:
Client kết nối tới `/ws?token=<ACCESS_TOKEN>`. Client gửi định kỳ ping/pong (Heartbeat) mỗi 25s.

### Các loại gói tin máy chủ đẩy xuống (Server-to-Client):
1. **`INIT_CONNECTED`**:
   ```json
   { "type": "INIT_CONNECTED", "data": { "username": "admin", "role": "admin", "serverTime": 1730000000 } }
   ```
2. **`TELEMETRY_TOP`**:
   ```json
   { "type": "TELEMETRY_TOP", "data": { "ts": 1730000002, "uptime_sec": 120, "rain_wet": true, "soil_top": 45.2, "rssi": -58 } }
   ```
3. **`TELEMETRY_BOTTOM`**:
   ```json
   { "type": "TELEMETRY_BOTTOM", "data": { "ts": 1730000002, "soil_bottom": 41.0, "tilt_x": 0.8, "tilt_y": -0.2, "tilt_delta": 0.3, "barrier": "OPEN", "buzzer": false, "rssi": -62 } }
   ```
4. **`ALGORITHM_EVALUATION`**:
   ```json
   {
     "type": "ALGORITHM_EVALUATION",
     "data": {
       "ts": 1730000002,
       "proposed": { "state": "WATCH", "changed": true, "reason": "Mưa tích lũy tăng kết hợp độ ẩm thấm nhanh", "snapshot": { ... } },
       "baseline": { "state": "NORMAL", "changed": false, "reason": "...", "snapshot": { ... } },
       "is_latched": false,
       "scenario": "soaking"
     }
   }
   ```
5. **`NODE_STATUS`**: Cập nhật trạng thái `online` / `offline` của từng node ESP8266 khi mất tín hiệu quá 6s.
6. **`CMD_ACK`**: Phản hồi tức thời khi phần cứng chấp hành hoàn tất lệnh từ xa.
