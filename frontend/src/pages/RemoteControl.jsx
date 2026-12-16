import React, { useState, useEffect } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  Radio,
  SlidersHorizontal,
  VolumeX,
  Volume2,
  RefreshCw,
  Send,
  CheckCircle,
  XCircle,
  AlertOctagon,
  Clock,
  History,
  Power,
  Lightbulb,
  Sparkles
} from 'lucide-react';
import { ModalConfirm } from '../components/ModalConfirm';
import { useAuth } from '../context/AuthContext';

export function RemoteControl({ nodeStatus, latestData, algorithmData }) {
  const { token } = useAuth();
  const [controlMode, setControlMode] = useState('AUTO');
  const [barrierState, setBarrierState] = useState('OPEN');
  const [buzzerState, setBuzzerState] = useState(false);
  const [ledState, setLedState] = useState('GREEN');
  const [isLatched, setIsLatched] = useState(false);

  // Safe reset state
  const [safeInfo, setSafeInfo] = useState({
    safeDuration: 0,
    requiredDuration: 10,
    thresholdDeg: 1.5,
    currentTiltDelta: 0.1
  });
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Command in flight status
  const [pendingAction, setPendingAction] = useState(null);
  const [actionFeedback, setActionFeedback] = useState(null);

  // Command history table
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const isBottomOnline = nodeStatus?.node_bottom?.status === 'online';

  // Load initial status and history
  const loadInitialData = async () => {
    try {
      const res = await fetch('/api/telemetry/latest', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const json = await res.json();
        setControlMode(json.runtime.control_mode || 'AUTO');
        setBarrierState(json.runtime.barrier || 'OPEN');
        setBuzzerState(Boolean(json.runtime.buzzer));
        setLedState(json.runtime.led || 'GREEN');
        setIsLatched(Boolean(json.runtime.is_latched));
        setSafeInfo({
          safeDuration: json.latest.safe_duration_sec || 0,
          requiredDuration: json.latest.safe_open_duration_sec ?? 10,
          thresholdDeg: json.latest.safe_open_tilt_threshold ?? 1.5,
          currentTiltDelta: json.latest.tilt_delta_smoothed ?? 0
        });
      }

      fetchHistory();
    } catch (e) {
      console.error(e);
    }
  };

  const fetchHistory = async () => {
    setLoadingHistory(true);
    try {
      const res = await fetch('/api/control/history?limit=30', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        const json = await res.json();
        setHistory(json.commands || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    loadInitialData();
  }, []);

  // Update real-time via WS
  useEffect(() => {
    if (!latestData) return;

    if (latestData.type === 'TELEMETRY_BOTTOM') {
      if (latestData.data.barrier) setBarrierState(latestData.data.barrier);
      if (latestData.data.buzzer !== undefined) setBuzzerState(Boolean(latestData.data.buzzer));
      if (latestData.data.led) setLedState(latestData.data.led);
    }

    if (latestData.type === 'CMD_ACK') {
      if (latestData.data?.state) {
        if (latestData.data.state.barrier) setBarrierState(latestData.data.state.barrier);
        if (latestData.data.state.buzzer !== undefined) setBuzzerState(Boolean(latestData.data.state.buzzer));
        if (latestData.data.state.led) setLedState(latestData.data.state.led);
      }
      fetchHistory();
    }
  }, [latestData]);

  useEffect(() => {
    if (algorithmData) {
      setIsLatched(Boolean(algorithmData.is_latched));
      const snap = algorithmData.proposed?.snapshot;
      if (snap) {
        setSafeInfo((prev) => ({
          ...prev,
          safeDuration: snap.safe_duration_sec ?? prev.safeDuration,
          currentTiltDelta: snap.tilt_delta_smoothed ?? prev.currentTiltDelta,
          requiredDuration: snap.safe_open_duration_sec ?? prev.requiredDuration,
          thresholdDeg: snap.safe_open_tilt_threshold ?? prev.thresholdDeg
        }));
      }

      const propState = algorithmData.proposed?.state;
      if (propState === 'MOVEMENT') {
        setLedState('RED');
        setBuzzerState(true);
        if (controlMode === 'AUTO') setBarrierState('CLOSED');
      } else if (propState === 'WATCH') {
        setLedState('YELLOW');
        setBuzzerState(false);
      } else if (propState === 'NORMAL') {
        setLedState('GREEN');
        setBuzzerState(false);
      }
    }

  }, [algorithmData, controlMode]);

  // Dispatch Command API
  const sendCommand = async (action, value = null, force = false) => {
    if (!isBottomOnline) {
      setActionFeedback({
        type: 'error',
        message: 'Lỗi: ESP8266 điều khiển (node_bottom) đang OFFLINE! Không thể phát lệnh.'
      });
      return false;
    }

    setPendingAction(action + (value ? `_${value}` : ''));
    setActionFeedback(null);

    try {
      const res = await fetch('/api/control/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, value, force })
      });

      const json = await res.json();

      if (res.ok) {
        setActionFeedback({
          type: 'success',
          message: json.message || 'Thiết bị đã thực thi và gửi phản hồi ACK thành công!'
        });
        if (action === 'set_mode') setControlMode(value);
        if (action === 'barrier_close') setBarrierState('CLOSED');
        if (action === 'barrier_open') setBarrierState('OPEN');
        if (action === 'buzzer_on') setBuzzerState(true);
        if (action === 'buzzer_mute' || action === 'buzzer_off') setBuzzerState(false);
        if (action === 'set_led') setLedState(value);
        if (action === 'reset_alarm') {
          setBarrierState('OPEN');
          setIsLatched(false);
          setBuzzerState(false);
          setLedState('GREEN');
        }
        return true;
      } else {
        if (json.requiresConfirm) {
          setIsModalOpen(true);
        }
        setActionFeedback({
          type: 'error',
          message: json.error || 'Lệnh thất bại.'
        });
        return false;
      }
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message: 'Lỗi mạng hoặc server không phản hồi: ' + err.message
      });
      return false;
    } finally {
      setPendingAction(null);
      fetchHistory();
    }
  };

  // Nút đóng/mở barrier trong cùng 1 nút: ON thì mở, OFF thì đóng
  const handleToggleBarrier = () => {
    if (barrierState === 'OPEN') {
      // Đang MỞ (ON) -> Bấm để ĐÓNG (OFF)
      sendCommand('barrier_close');
    } else {
      // Đang ĐÓNG (OFF) -> Bấm để MỞ (ON)
      if (isLatched) {
        setIsModalOpen(true);
      } else {
        sendCommand('barrier_open');
      }
    }
  };

  // Nút mở/tắt còi trong cùng 1 nút: ON thì kêu, OFF thì tắt
  const handleToggleBuzzer = () => {
    if (buzzerState) {
      // Đang BẬT / KÊU (ON) -> Bấm để TẮT (OFF)
      sendCommand('buzzer_mute');
    } else {
      // Đang TẮT (OFF) -> Bấm để MỞ / BẬT (ON)
      sendCommand('buzzer_on');
    }
  };

  // Nút chọn LED
  const handleSelectLed = (color) => {
    sendCommand('set_led', color);
  };

  return (
    <div className="space-y-6">
      {/* Node Bottom Offline Warning Banner */}
      {!isBottomOnline && (
        <div className="bg-red-500/20 border-2 border-red-500 text-red-200 p-4 rounded-xl flex items-center gap-3">
          <AlertOctagon className="w-6 h-6 text-red-400 shrink-0" />
          <div className="text-sm">
            <strong className="font-bold">CẢNH BÁO: VI ĐIỀU KHIỂN CHẤP HÀNH (ESP #2) ĐANG OFFLINE!</strong>
            <p className="text-xs text-red-300 mt-0.5">
              Toàn bộ các nút bấm điều khiển bị khóa tạm thời để ngăn ngừa tình trạng nhận lệnh ảo. Vui lòng cấp điện và kết nối Wi-Fi cho ESP8266 chân dốc.
            </p>
          </div>
        </div>
      )}

      {/* Action feedback banner */}
      {actionFeedback && (
        <div
          className={`p-4 rounded-xl flex items-center justify-between text-sm ${
            actionFeedback.type === 'success'
              ? 'bg-emerald-500/20 border border-emerald-500 text-emerald-300'
              : 'bg-red-500/20 border border-red-500 text-red-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {actionFeedback.type === 'success' ? <CheckCircle className="w-5 h-5" /> : <XCircle className="w-5 h-5" />}
            <span>{actionFeedback.message}</span>
          </div>
          <button onClick={() => setActionFeedback(null)} className="text-xs underline hover:opacity-80">
            Đóng
          </button>
        </div>
      )}

      {/* Main Control Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Chế độ điều khiển & Trạng thái hiện hành */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-6">
          <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <SlidersHorizontal className="w-5 h-5 text-sky-400" />
            Chế Độ Hoạt Động (Mode)
          </h2>

          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-lg border border-slate-800">
              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'set_mode'}
                onClick={() => sendCommand('set_mode', 'AUTO')}
                className={`py-2 px-3 rounded-md text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                  controlMode === 'AUTO'
                    ? 'bg-sky-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <span>TỰ ĐỘNG (AUTO)</span>
              </button>
              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'set_mode'}
                onClick={() => sendCommand('set_mode', 'MANUAL')}
                className={`py-2 px-3 rounded-md text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                  controlMode === 'MANUAL'
                    ? 'bg-amber-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <span>THỦ CÔNG (MANUAL)</span>
              </button>
            </div>

            <p className="text-xs text-slate-400 leading-relaxed">
              {controlMode === 'AUTO'
                ? '• Chế độ AUTO: Khi phát hiện MOVEMENT, hệ thống tự động hạ Barie chặn đường ngay lập tức.'
                : '• Chế độ MANUAL: Người vận hành tự chịu trách nhiệm đóng/mở barie theo quyết định riêng.'}
            </p>
          </div>

          <div className="pt-4 border-t border-slate-800 space-y-3">
            <h3 className="text-xs uppercase font-semibold text-slate-400 tracking-wider">
              Trạng thái Thiết bị Ngoại vi
            </h3>
            <div className="flex items-center justify-between p-3 rounded-lg bg-slate-950 border border-slate-800 text-sm">
              <span className="text-slate-300">Barie Servo SG90:</span>
              <span className={`font-mono font-bold ${barrierState === 'CLOSED' ? 'text-red-400' : 'text-emerald-400'}`}>
                {barrierState === 'CLOSED' ? 'ĐANG ĐÓNG (OFF)' : 'ĐANG MỞ (ON)'}
              </span>
            </div>
            <div className="flex items-center justify-between p-3 rounded-lg bg-slate-950 border border-slate-800 text-sm">
              <span className="text-slate-300">Còi Buzzer Cảnh Báo:</span>
              <span className={`font-mono font-bold ${buzzerState ? 'text-amber-400 animate-pulse' : 'text-slate-400'}`}>
                {buzzerState ? 'ĐANG KÊU (ON)' : 'TẮT (OFF)'}
              </span>
            </div>
            <div className="flex items-center justify-between p-3 rounded-lg bg-slate-950 border border-slate-800 text-sm">
              <span className="text-slate-300">Đèn LED Hiện Tại:</span>
              <span className={`font-mono font-bold ${
                ledState === 'RED' ? 'text-red-400' :
                ledState === 'YELLOW' ? 'text-amber-400' :
                ledState === 'GREEN' ? 'text-emerald-400' : 'text-slate-400'
              }`}>
                {ledState === 'RED' ? 'ĐỎ (SẠT LỞ)' :
                 ledState === 'YELLOW' ? 'VÀNG (CẢNH GIỚI)' :
                 ledState === 'GREEN' ? 'XANH (AN TOÀN)' : 'TẮT'}
              </span>
            </div>
            <div className="flex items-center justify-between p-3 rounded-lg bg-slate-950 border border-slate-800 text-sm">
              <span className="text-slate-300">Khóa Latch An Toàn:</span>
              <span className={`font-mono font-bold ${isLatched ? 'text-red-400' : 'text-emerald-400'}`}>
                {isLatched ? 'BARIE CHỜ XÁC NHẬN MỞ' : 'ĐÃ GIẢI PHÓNG CHỐT BARIE'}
              </span>
            </div>
          </div>
        </div>

        {/* Middle Column: Bảng Nút Lệnh Điều Khiển Trực Tiếp */}
        <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <Radio className="w-5 h-5 text-sky-400" />
              Lệnh Điều Khiển Chấp Hành Từ Xa (Chỉ Admin)
            </h2>
            <span className="text-xs bg-slate-800 text-slate-300 px-2.5 py-1 rounded-md font-mono">
              QoS 1 • Timeout 5s
            </span>
          </div>

          {/* GRID 2 NÚT CHÍNH: NÚT BARRIER VÀ NÚT CÒI (ĐÓNG/MỞ TRONG CÙNG 1 NÚT) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* NÚT 1: ĐÓNG & MỞ BARRIER TRONG CÙNG 1 NÚT (ON = MỞ, OFF = ĐÓNG) */}
            <div className={`p-5 rounded-xl border transition-all ${
              barrierState === 'OPEN'
                ? 'bg-emerald-950/20 border-emerald-500/40 hover:border-emerald-500/60'
                : 'bg-red-950/20 border-red-500/40 hover:border-red-500/60'
            }`}>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <div className={`w-3 h-3 rounded-full ${barrierState === 'OPEN' ? 'bg-emerald-500 shadow-lg shadow-emerald-500/50' : 'bg-red-500 shadow-lg shadow-red-500/50'}`} />
                  <span className="font-bold text-sm text-slate-100">
                    Barie Tự Động (Servo SG90)
                  </span>
                </div>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-black tracking-wide font-mono ${
                  barrierState === 'OPEN'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-red-500/20 text-red-300 border border-red-500/40'
                }`}>
                  {barrierState === 'OPEN' ? 'BẬT: MỞ (ON)' : 'TẮT: ĐÓNG (OFF)'}
                </span>
              </div>

              <p className="text-xs text-slate-400 mb-4 min-h-[32px]">
                {barrierState === 'OPEN'
                  ? 'Thanh chắn đang MỞ (0°) cho xe lưu thông. Nhấn nút để hạ barie đóng đường.'
                  : 'Thanh chắn đang ĐÓNG (90°) chặn đường an toàn. Nhấn nút để mở lại barie.'}
              </p>

              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'barrier_close' || pendingAction === 'barrier_open'}
                onClick={handleToggleBarrier}
                className={`w-full py-3 px-4 rounded-xl font-bold text-sm transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed ${
                  barrierState === 'OPEN'
                    ? 'bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-500 hover:to-rose-600 text-white shadow-red-900/30'
                    : 'bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-500 hover:to-teal-600 text-white shadow-emerald-900/30'
                }`}
              >
                {barrierState === 'OPEN' ? (
                  <>
                    <AlertOctagon className="w-5 h-5 text-white shrink-0" />
                    <span>HẠ BARIE (ĐÓNG - OFF)</span>
                  </>
                ) : (
                  <>
                    <CheckCircle className="w-5 h-5 text-white shrink-0" />
                    <span>NÂNG BARIE (MỞ - ON)</span>
                  </>
                )}
              </button>

              {(pendingAction === 'barrier_close' || pendingAction === 'barrier_open') && (
                <span className="text-xs text-sky-400 mt-2 block animate-pulse text-center">
                  Đang gửi lệnh &amp; chờ vi điều khiển phản hồi...
                </span>
              )}
            </div>

            {/* NÚT 2: MỞ CÒI & TẮT CÒI TRONG CÙNG 1 NÚT */}
            <div className={`p-5 rounded-xl border transition-all ${
              buzzerState
                ? 'bg-amber-950/20 border-amber-500/40 hover:border-amber-500/60 ring-1 ring-amber-500/30'
                : 'bg-slate-950/40 border-slate-800 hover:border-slate-700'
            }`}>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <div className={`w-3 h-3 rounded-full ${buzzerState ? 'bg-amber-400 animate-ping' : 'bg-slate-600'}`} />
                  <span className="font-bold text-sm text-slate-100">
                    Còi Báo Động (Buzzer)
                  </span>
                </div>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-black tracking-wide font-mono ${
                  buzzerState
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}>
                  {buzzerState ? 'ĐANG KÊU (ON)' : 'ĐANG TẮT (OFF)'}
                </span>
              </div>

              <p className="text-xs text-slate-400 mb-4 min-h-[32px]">
                {buzzerState
                  ? 'Còi hiện trường đang BẬT kêu liên tục. Nhấn nút để tắt còi báo động.'
                  : 'Còi hiện trường đang TẮT. Nhấn nút để bật còi phát âm thanh cảnh báo.'}
              </p>

              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'buzzer_mute' || pendingAction === 'buzzer_on'}
                onClick={handleToggleBuzzer}
                className={`w-full py-3 px-4 rounded-xl font-bold text-sm transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed ${
                  buzzerState
                    ? 'bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white shadow-amber-900/30'
                    : 'bg-gradient-to-r from-sky-600 to-blue-600 hover:from-sky-500 hover:to-blue-500 text-white shadow-sky-900/30'
                }`}
              >
                {buzzerState ? (
                  <>
                    <VolumeX className="w-5 h-5 text-white shrink-0" />
                    <span>TẮT CÒI BÁO ĐỘNG (OFF)</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-5 h-5 text-white shrink-0" />
                    <span>MỞ CÒI BÁO ĐỘNG (ON)</span>
                  </>
                )}
              </button>

              {(pendingAction === 'buzzer_mute' || pendingAction === 'buzzer_on') && (
                <span className="text-xs text-sky-400 mt-2 block animate-pulse text-center">
                  Đang gửi lệnh &amp; chờ vi điều khiển phản hồi...
                </span>
              )}
            </div>
          </div>

          {/* NÚT 3: CỤM NÚT CHỌN ĐÈN LED (LED SELECTOR) */}
          <div className="p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lightbulb className="w-5 h-5 text-amber-400" />
                <h3 className="font-bold text-sm text-slate-100">
                  Điều Khiển &amp; Chọn Đèn LED Cảnh Báo
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400">Đèn hiện tại:</span>
                <span className={`px-2.5 py-0.5 rounded-full text-xs font-black font-mono tracking-wider ${
                  ledState === 'RED'
                    ? 'bg-red-500/20 text-red-300 border border-red-500/50 shadow-sm shadow-red-500/20'
                    : ledState === 'YELLOW'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50 shadow-sm shadow-amber-500/20'
                    : ledState === 'GREEN'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50 shadow-sm shadow-emerald-500/20'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}>
                  {ledState === 'RED' && '🔴 LED ĐỎ (SẠT LỞ / MOVEMENT)'}
                  {ledState === 'YELLOW' && '🟡 LED VÀNG (CẢNH GIỚI / WATCH)'}
                  {ledState === 'GREEN' && '🟢 LED XANH (AN TOÀN / NORMAL)'}
                  {ledState === 'OFF' && '⚫ TẤT CẢ LED ĐÃ TẮT'}
                  {!['RED', 'YELLOW', 'GREEN', 'OFF'].includes(ledState) && ledState}
                </span>
              </div>
            </div>

            <p className="text-xs text-slate-400">
              Chọn màu đèn LED để xuất tín hiệu trực tiếp tại chân dốc (D7: Xanh, D8: Vàng, D2/D0: Đỏ). Tự động giữ nguyên trạng thái cho đến khi đổi trạng thái hệ thống hoặc bạn chọn màu khác.
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              {/* Option 1: LED Xanh */}
              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'set_led_GREEN'}
                onClick={() => handleSelectLed('GREEN')}
                className={`p-3 rounded-xl border text-center transition flex flex-col items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed ${
                  ledState === 'GREEN'
                    ? 'bg-emerald-600/30 border-emerald-500 text-emerald-200 ring-2 ring-emerald-500/50 shadow-lg shadow-emerald-950/50'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-emerald-500/40 hover:bg-slate-800/80'
                }`}
              >
                <div className="w-4 h-4 rounded-full bg-emerald-500 shadow-md shadow-emerald-400/50" />
                <span className="text-xs font-bold">LED Xanh</span>
                <span className="text-[10px] text-slate-400 font-mono">Bình thường</span>
              </button>

              {/* Option 2: LED Vàng */}
              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'set_led_YELLOW'}
                onClick={() => handleSelectLed('YELLOW')}
                className={`p-3 rounded-xl border text-center transition flex flex-col items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed ${
                  ledState === 'YELLOW'
                    ? 'bg-amber-600/30 border-amber-500 text-amber-200 ring-2 ring-amber-500/50 shadow-lg shadow-amber-950/50'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-amber-500/40 hover:bg-slate-800/80'
                }`}
              >
                <div className="w-4 h-4 rounded-full bg-amber-400 shadow-md shadow-amber-400/50" />
                <span className="text-xs font-bold">LED Vàng</span>
                <span className="text-[10px] text-slate-400 font-mono">Cảnh giới</span>
              </button>

              {/* Option 3: LED Đỏ */}
              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'set_led_RED'}
                onClick={() => handleSelectLed('RED')}
                className={`p-3 rounded-xl border text-center transition flex flex-col items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed ${
                  ledState === 'RED'
                    ? 'bg-red-600/30 border-red-500 text-red-200 ring-2 ring-red-500/50 shadow-lg shadow-red-950/50'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-red-500/40 hover:bg-slate-800/80'
                }`}
              >
                <div className="w-4 h-4 rounded-full bg-red-500 shadow-md shadow-red-400/50" />
                <span className="text-xs font-bold">LED Đỏ</span>
                <span className="text-[10px] text-slate-400 font-mono">Sạt lở đất</span>
              </button>

              {/* Option 4: Tắt LED */}
              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'set_led_OFF'}
                onClick={() => handleSelectLed('OFF')}
                className={`p-3 rounded-xl border text-center transition flex flex-col items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed ${
                  ledState === 'OFF'
                    ? 'bg-slate-800 border-slate-600 text-white ring-2 ring-slate-500 shadow-lg'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:border-slate-700 hover:bg-slate-800/80'
                }`}
              >
                <div className="w-4 h-4 rounded-full bg-slate-700 border border-slate-600" />
                <span className="text-xs font-bold">Tắt Hết LED</span>
                <span className="text-[10px] text-slate-500 font-mono">Thủ công</span>
              </button>

              {/* Option 5: Test LED & Còi */}
              <button
                type="button"
                disabled={!isBottomOnline || pendingAction === 'set_led_test'}
                onClick={() => sendCommand('set_led_test', 'TEST_CYCLE')}
                className="col-span-2 sm:col-span-1 p-3 rounded-xl border border-slate-800 bg-slate-900 text-slate-300 hover:border-sky-500/50 hover:bg-slate-800/80 text-center transition flex flex-col items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed group"
              >
                <Sparkles className="w-4 h-4 text-sky-400 group-hover:rotate-12 transition-transform" />
                <span className="text-xs font-bold text-sky-300">Test Đèn/Còi</span>
                <span className="text-[10px] text-slate-400 font-mono">Chạy chu trình</span>
              </button>
            </div>
          </div>

          {/* NÚT QUAN TRỌNG NHẤT: XÁC NHẬN AN TOÀN VÀ MỞ LẠI (2-STEP MODAL) */}
          <div className="p-5 rounded-xl bg-gradient-to-r from-emerald-950/60 to-slate-900 border-2 border-emerald-500/60 shadow-xl space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-extrabold text-sm sm:text-base text-emerald-300 flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-emerald-400" />
                  XÁC NHẬN MỞ BARIE
                </h3>
                <p className="text-xs text-slate-300 mt-1">
                  Hệ thống đối chiếu độ ổn định góc nghiêng (&lt; {safeInfo.thresholdDeg}° trong &gt;= {safeInfo.requiredDuration} giây). Hộp thoại xác nhận gồm 2 bước.
                </p>
              </div>

              <button
                type="button"
                disabled={!isBottomOnline}
                onClick={() => setIsModalOpen(true)}
                className="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg whitespace-nowrap transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Xác Nhận &amp; Mở Lại
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 3. Lịch Sử Lệnh Điều Khiển (Command Audit Log) */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-slate-200 flex items-center gap-2 text-sm sm:text-base">
            <History className="w-5 h-5 text-sky-400" />
            Lịch Sử Lệnh Điều Khiển &amp; Phản Hồi ACK
          </h3>
          <button
            onClick={fetchHistory}
            className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-300">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
              <tr>
                <th className="p-3">Thời điểm</th>
                <th className="p-3">Người gửi</th>
                <th className="p-3">IP Nguồn</th>
                <th className="p-3">Hành động</th>
                <th className="p-3">Trạng thái</th>
                <th className="p-3">Phản hồi thiết bị (ACK)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono">
              {history.length === 0 ? (
                <tr>
                  <td colSpan="6" className="p-4 text-center text-slate-500 font-sans">
                    Chưa có lệnh điều khiển nào được ghi lại.
                  </td>
                </tr>
              ) : (
                history.map((cmd) => (
                  <tr key={cmd.id} className="hover:bg-slate-800/40 transition">
                    <td className="p-3 text-slate-400 whitespace-nowrap">
                      {new Date(cmd.created_at).toLocaleTimeString()}
                    </td>
                    <td className="p-3 font-semibold text-slate-200">{cmd.username}</td>
                    <td className="p-3 text-slate-400">{cmd.client_ip}</td>
                    <td className="p-3 text-sky-400 font-bold">{cmd.action}</td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          cmd.status === 'acked'
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                            : cmd.status === 'pending'
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                            : 'bg-red-500/20 text-red-300 border border-red-500/30'
                        }`}
                      >
                        {cmd.status}
                      </span>
                    </td>
                    <td className="p-3 text-slate-300 font-sans max-w-xs truncate">
                      {cmd.ack_msg || (cmd.status === 'pending' ? 'Đang chờ vi điều khiển phản hồi...' : '--')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2-Step Confirmation Modal */}
      <ModalConfirm
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onConfirm={({ force }) => sendCommand('reset_alarm', null, force)}
        safeInfo={safeInfo}
        isSubmitting={pendingAction === 'reset_alarm'}
        errorMessage={actionFeedback?.type === 'error' ? actionFeedback.message : null}
      />
    </div>
  );
}
