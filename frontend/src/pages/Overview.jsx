import React, { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import {
  CloudRain,
  Droplets,
  Compass,
  Activity,
  Shield,
  Clock,
  Radio,
  AlertTriangle,
  CheckCircle,
  Volume2,
  VolumeX,
  Gauge
} from 'lucide-react';

export function Overview({ algorithmData, telemetryByNode, nodeStatus, isStale }) {
  const { token } = useAuth();
  const [telemetry, setTelemetry] = useState(null);
  const [loading, setLoading] = useState(true);

  // Fetch initial telemetry snapshot
  const fetchSnapshot = useCallback(async () => {
    try {
      const res = await fetch('/api/telemetry/latest', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error(`Telemetry snapshot HTTP ${res.status}`);
      const data = await res.json();
      setTelemetry(data);
    } catch (e) {
      console.error('Error fetching snapshot:', e);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    fetchSnapshot();
    const interval = setInterval(fetchSnapshot, 10000); // sync every 10s fallback
    return () => clearInterval(interval);
  }, [fetchSnapshot]);

  const topData = telemetryByNode.TELEMETRY_TOP;
  const bottomData = telemetryByNode.TELEMETRY_BOTTOM;

  useEffect(() => {
    if (topData) {
      setTelemetry((prev) => {
        return {
          ...prev,
          latest: {
            ...prev?.latest,
            rain_wet: topData.rain_wet,
            soil_top: topData.soil_top,
            soil_top_raw: topData.soil_top_raw
          }
        };
      });
    }

  }, [topData]);

  useEffect(() => {
    if (bottomData) {
      setTelemetry((prev) => {
        return {
          ...prev,
          runtime: {
            ...prev?.runtime,
            barrier: bottomData.barrier,
            buzzer: bottomData.buzzer
          },
          latest: {
            ...prev?.latest,
            soil_bottom: bottomData.soil_bottom,
            soil_bottom_raw: bottomData.soil_bottom_raw,
            tilt_x: bottomData.tilt_x,
            tilt_y: bottomData.tilt_y,
            tilt_delta: bottomData.tilt_delta
          }
        };
      });
    }
  }, [bottomData]);

  useEffect(() => {
    if (nodeStatus.node_top.status === 'offline') {
      setTelemetry(prev => prev ? { ...prev, latest: { ...prev.latest, rain_wet: null } } : prev);
    }
  }, [nodeStatus.node_top.status]);

  useEffect(() => {
    if (algorithmData) {
      setTelemetry((prev) => {
        return {
          ...prev,
          runtime: {
            ...prev?.runtime,
            proposed_state: algorithmData.proposed.state,
            baseline_state: algorithmData.baseline.state,
            is_latched: algorithmData.is_latched
          },
          latest: {
            ...prev?.latest,
            soil_derivative: algorithmData.proposed.snapshot?.soil_derivative ?? prev?.latest?.soil_derivative,
            soil_bottom_derivative: algorithmData.proposed.snapshot?.soil_bottom_derivative ?? prev?.latest?.soil_bottom_derivative,
            soil_response_lag_sec: algorithmData.proposed.snapshot?.soil_response_lag_sec ?? null,
            watch_pending: algorithmData.proposed.snapshot?.watch_pending ?? false,
            watch_confirm_duration_sec: algorithmData.proposed.snapshot?.watch_confirm_duration_sec ?? 0,
            watch_persistence_sec: algorithmData.proposed.snapshot?.watch_persistence_sec ?? 10,
            tilt_delta_smoothed: algorithmData.proposed.snapshot?.tilt_delta_smoothed ?? prev?.latest?.tilt_delta_smoothed
          }
        };
      });
    }
  }, [algorithmData]);

  if ((loading && !telemetry) || !telemetry?.runtime?.proposed_state) {
    return (
      <div className="flex items-center justify-center min-h-[50vh] text-slate-400">
        <Activity className="w-8 h-8 animate-spin text-sky-400 mr-3" />
        Đang đồng bộ dữ liệu cảm biến từ máy chủ...
      </div>
    );
  }

  const runtime = telemetry?.runtime || {};
  const current = telemetry?.latest || {};
  const proposedState = runtime.proposed_state || 'NORMAL';
  const isLatched = Boolean(runtime.is_latched);

  // Status Styling Configuration
  const stateConfig = {
    NORMAL: {
      title: 'AN TOÀN (NORMAL)',
      color: 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400',
      badge: 'bg-emerald-500 text-emerald-950 font-bold',
      desc: 'Mái taluy ổn định. Không có dấu hiệu dịch chuyển đất nguy hiểm.'
    },
    WATCH: {
      title: 'CẦN THEO DÕI (WATCH)',
      color: 'bg-amber-500/10 border-amber-500/40 text-amber-400',
      badge: 'bg-amber-500 text-amber-950 font-bold',
      desc: 'Mưa kéo dài hoặc đất đang ngấm nước nhanh. Đang giám sát diễn biến.'
    },
    MOVEMENT: {
      title: 'BÁO ĐỘNG SẠT LỞ (MOVEMENT)',
      color: 'bg-red-500/15 border-red-500 text-red-400 animate-pulse',
      badge: 'bg-red-500 text-white font-bold',
      desc: 'ĐÃ PHÁT HIỆN BIẾN THIÊN GÓC NGHIÊNG BẤT THƯỜNG! BARIE TỰ ĐỘNG HẠ ĐÓNG ĐƯỜNG!'
    }
  }[proposedState] || stateConfig.NORMAL;

  return (
    <div className="space-y-6">
      {/* 1. THẺ TRẠNG THÁI CHÍNH LỚN */}
      <div className={`border rounded-2xl p-6 sm:p-8 transition-all shadow-xl ${stateConfig.color} relative overflow-hidden`}>
        {isStale && (
          <div className="absolute top-3 right-4 bg-amber-500/20 text-amber-300 border border-amber-500/40 px-3 py-1 rounded-md text-xs font-mono">
            ⚠ Dữ liệu chưa cập nhật (&gt;8s)
          </div>
        )}

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <span className={`px-3 py-1 rounded-lg text-xs uppercase tracking-wider ${stateConfig.badge}`}>
                {proposedState}
              </span>
              <span className="text-xs text-slate-400 font-mono flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" /> Thuật toán đề xuất A
              </span>
              {isLatched && (
                <span className="bg-red-900/60 text-red-300 border border-red-700/60 text-xs px-2.5 py-0.5 rounded font-mono font-bold">
                  🔒 BARIE CHỜ XÁC NHẬN MỞ
                </span>
              )}
            </div>
            <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white">
              {isLatched && proposedState === 'NORMAL' ? 'GÓC ĐÃ ỔN ĐỊNH' : stateConfig.title}
            </h1>
            <p className="text-sm sm:text-base text-slate-300 max-w-2xl">
              {isLatched && proposedState !== 'MOVEMENT'
                ? 'Cảnh báo chuyển động đã kết thúc. Barie giữ đóng, chờ người vận hành xác nhận mở.'
                : stateConfig.desc}
            </p>
          </div>

          {/* Quick Actuator State Overview */}
          <div className="flex flex-wrap items-center gap-3 bg-slate-900/80 backdrop-blur border border-slate-800 p-4 rounded-xl">
            <div className="text-center px-3 border-r border-slate-800">
              <p className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">Barie Đường</p>
              <p className={`text-base font-bold font-mono mt-0.5 ${runtime.barrier === 'CLOSED' ? 'text-red-400' : 'text-emerald-400'}`}>
                {runtime.barrier === 'CLOSED' ? 'HẠ ĐÓNG' : 'MỞ THÔNG'}
              </p>
            </div>
            <div className="text-center px-3 border-r border-slate-800">
              <p className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">Còi Cảnh Báo</p>
              <p className={`text-base font-bold font-mono mt-0.5 flex items-center justify-center gap-1 ${runtime.buzzer ? 'text-red-400 animate-bounce' : 'text-slate-400'}`}>
                {runtime.buzzer ? <Volume2 className="w-4 h-4 text-red-400" /> : <VolumeX className="w-4 h-4" />}
                {runtime.buzzer ? 'KÊU' : 'TẮT'}
              </p>
            </div>
            <div className="text-center px-3">
              <p className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">Chế Độ</p>
              <p className="text-base font-bold font-mono text-sky-400 mt-0.5">
                {runtime.control_mode || 'AUTO'}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 2. CÁC THẺ ĐO LƯỜNG THỰC TẾ (TELEMETRY METRICS) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {/* Metric 1: Mưa */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 hover:border-slate-700 transition">
          <div className="flex items-center justify-between text-slate-400 mb-3">
            <span className="text-xs uppercase font-semibold tracking-wider flex items-center gap-1.5">
              <CloudRain className="w-4 h-4 text-sky-400" /> Tấm cảm biến YL-83
            </span>
            <span className="text-[10px] bg-slate-800 px-2 py-0.5 rounded font-mono text-slate-300">ESP #1 Đỉnh</span>
          </div>
          <div className="space-y-1">
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-extrabold font-mono text-white">
                {current.rain_wet === true ? 'Ướt' : current.rain_wet === false ? 'Khô' : 'Chưa có dữ liệu'}
              </span>
            </div>
          </div>
        </div>

        {/* Metric 2: Độ ẩm đất tầng trên */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 hover:border-slate-700 transition">
          <div className="flex items-center justify-between text-slate-400 mb-3">
            <span className="text-xs uppercase font-semibold tracking-wider flex items-center gap-1.5">
              <Droplets className="w-4 h-4 text-emerald-400" /> Độ ẩm lớp nông
            </span>
            <span className="text-[10px] bg-slate-800 px-2 py-0.5 rounded font-mono text-slate-300">ESP #1 Đỉnh</span>
          </div>
          <div className="space-y-1">
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-extrabold font-mono text-white">
                {current.soil_top !== undefined && current.soil_top !== null ? current.soil_top : '--'}
              </span>
              <span className="text-sm font-semibold text-slate-400">%</span>
            </div>
            <p className="text-xs text-slate-400">ADC thô: {current.soil_top_raw ?? '--'}</p>
            <div className="text-xs text-slate-400 pt-2 flex justify-between border-t border-slate-800/80">
              <span>Xu hướng độ ẩm:</span>
              <strong className="text-emerald-400 font-mono">{current.soil_derivative ?? 0} điểm %/phút</strong>
            </div>
          </div>
        </div>

        {/* Metric 3: Độ ẩm đất tầng dưới chân dốc */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 hover:border-slate-700 transition">
          <div className="flex items-center justify-between text-slate-400 mb-3">
            <span className="text-xs uppercase font-semibold tracking-wider flex items-center gap-1.5">
              <Droplets className="w-4 h-4 text-cyan-400" /> Độ ẩm lớp sâu
            </span>
            <span className="text-[10px] bg-slate-800 px-2 py-0.5 rounded font-mono text-slate-300">ESP #2 Chân</span>
          </div>
          <div className="space-y-1">
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-extrabold font-mono text-white">
                {current.soil_bottom !== undefined && current.soil_bottom !== null ? current.soil_bottom : '--'}
              </span>
              <span className="text-sm font-semibold text-slate-400">%</span>
            </div>
            <div className="text-xs text-slate-400 pt-2 flex justify-between border-t border-slate-800/80">
              <span>Xu hướng độ ẩm:</span>
              <strong className="text-cyan-300 font-mono">
                {current.soil_bottom_derivative ?? 0} điểm %/phút
              </strong>
            </div>
            <p className="text-xs text-slate-400">ADC thô: {current.soil_bottom_raw ?? '--'}</p>
          </div>
        </div>

        {/* Metric 4: Góc nghiêng & Delta Tilt */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 hover:border-slate-700 transition">
          <div className="flex items-center justify-between text-slate-400 mb-3">
            <span className="text-xs uppercase font-semibold tracking-wider flex items-center gap-1.5">
              <Compass className="w-4 h-4 text-violet-400" /> Biến Thiên Góc Nghiêng
            </span>
            <span className="text-[10px] bg-slate-800 px-2 py-0.5 rounded font-mono text-slate-300">MPU6050</span>
          </div>
          <div className="space-y-1">
            <div className="flex items-baseline gap-2">
              <span className={`text-3xl font-extrabold font-mono ${current.tilt_delta > 2.0 ? 'text-red-400' : 'text-white'}`}>
                {current.tilt_delta ?? '--'}
              </span>
              <span className="text-sm font-semibold text-slate-400">độ (góc mới nhất)</span>
            </div>
            <div className="text-xs text-slate-400 pt-2 flex justify-between border-t border-slate-800/80">
              <span>X: <strong className="text-slate-200 font-mono">{current.tilt_x ?? 0}°</strong></span>
              <span>Y: <strong className="text-slate-200 font-mono">{current.tilt_y ?? 0}°</strong></span>
              <span>EMA: <strong className="text-violet-300 font-mono">{current.tilt_delta_smoothed ?? '--'}°</strong></span>
            </div>
          </div>
        </div>
      </div>

      {current.watch_pending && (
        <p className="text-sm text-amber-300">
          Đang xác nhận điều kiện hai lớp đất: {Math.floor(current.watch_confirm_duration_sec ?? 0)}/{current.watch_persistence_sec ?? 10} giây.
        </p>
      )}
      {current.soil_response_lag_sec != null && (
        <p className="text-xs text-slate-400">
          Độ trễ phản ứng quan sát lớp nông → lớp sâu: {current.soil_response_lag_sec} giây.
        </p>
      )}
      {/* 3. BẢNG SO SÁNH 2 THUẬT TOÁN SONG SONG */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-6">
        <h2 className="text-base font-bold text-slate-200 mb-4 flex items-center gap-2">
          <Gauge className="w-5 h-5 text-sky-400" />
          Trạng Thái Đánh Giá Song Song 2 Thuật Toán
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Algorithm A */}
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-sky-400">Thuật toán Đề xuất A (Diễn biến thời gian)</span>
              <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                proposedState === 'MOVEMENT' ? 'bg-red-500 text-white' : (proposedState === 'WATCH' ? 'bg-amber-500 text-slate-950' : 'bg-emerald-500 text-slate-950')
              }`}>
                {proposedState}
              </span>
            </div>
            <p className="text-xs text-slate-400">
                Lọc EMA và theo dõi phản ứng hai lớp đất theo thời gian để xác nhận WATCH. Chuyển động được xác nhận theo góc MPU, barie giữ đóng đến khi có xác nhận mở.
            </p>
          </div>

          {/* Algorithm B */}
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-slate-400">Thuật toán Baseline B (Ngưỡng cố định)</span>
              <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                runtime.baseline_state === 'MOVEMENT' ? 'bg-red-500 text-white' : (runtime.baseline_state === 'WATCH' ? 'bg-amber-500 text-slate-950' : 'bg-emerald-500 text-slate-950')
              }`}>
                {runtime.baseline_state || 'NORMAL'}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              So sánh độc lập từng cảm biến với ngưỡng cố định. Dễ phát sinh cảnh báo giả do rung lắc chớp nhoáng và lập tức mất cảnh báo khi giá trị giảm.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
