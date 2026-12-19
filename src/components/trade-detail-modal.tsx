"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { ParsedTrade } from "@/lib/types";
import { formatTradeTime } from "@/lib/trading-day";
import {
  X,
  Clock,
  TrendingUp,
  TrendingDown,
  Image as ImageIcon,
  BookOpen,
  Maximize2,
  Trash2,
  ExternalLink,
  Save,
  Check,
  Eye,
} from "lucide-react";

interface TradeDetailModalProps {
  trade: ParsedTrade | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (tradeId: string, updates: Partial<ParsedTrade>) => Promise<void>;
  accountName?: string;
  readOnly?: boolean;
}

export function TradeDetailModal({
  trade,
  isOpen,
  onClose,
  onSave,
  accountName,
  readOnly = false,
}: TradeDetailModalProps) {
  const [mounted, setMounted] = React.useState(false);

  const [leccion, setLeccion] = React.useState<string>(trade?.leccion || "");
  const [captura, setCaptura] = React.useState<string>(trade?.captura || "");
  const [capturaPreviewOpen, setCapturaPreviewOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [savedSuccess, setSavedSuccess] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  // Sincronizar estado cuando cambia el trade o se abre el modal
  React.useEffect(() => {
    if (trade && isOpen) {
      setLeccion(trade.leccion || "");
      setCaptura(trade.captura || "");
      setSavedSuccess(false);
    }
  }, [trade, isOpen]);

  // Soporte para pegar imágenes directamente desde el portapapeles (Cmd/Ctrl + V)
  React.useEffect(() => {
    if (!isOpen) return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf("image") !== -1) {
          const file = items[i].getAsFile();
          if (file) {
            const reader = new FileReader();
            reader.onload = (event) => {
              if (event.target?.result) {
                setCaptura(String(event.target.result));
              }
            };
            reader.readAsDataURL(file);
          }
        }
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [isOpen]);

  // Cerrar al presionar Escape
  React.useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (capturaPreviewOpen) {
          setCapturaPreviewOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose, capturaPreviewOpen]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        if (ev.target?.result) {
          setCaptura(String(ev.target.result));
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSave = async () => {
    if (readOnly || !trade) return;
    setSaving(true);
    try {
      // Solo nota y captura: el resto de campos guardados en la base de datos no se toca
      await onSave(trade.id, {
        leccion: leccion.trim() || null,
        captura: captura.trim() || null,
      });

      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 2500);
    } catch (err) {
      console.error("Error guardando trade:", err);
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen || !trade || !mounted || typeof document === "undefined") return null;

  const isPositive = trade.netPnl >= 0;
  const isShort =
    trade.type.includes("SHORT") ||
    trade.type.includes("VENTA") ||
    trade.type === "SELL";

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-5 bg-slate-950/75 backdrop-blur-md animate-fadeIn overflow-y-auto"
        onClick={onClose}
      >
        <div
          className="relative w-full max-w-4xl my-auto max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="p-5 sm:p-6 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className={`h-11 w-11 rounded-xl flex items-center justify-center ${
                  isPositive
                    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                    : "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20"
                }`}
              >
                {isPositive ? (
                  <TrendingUp className="h-6 w-6" />
                ) : (
                  <TrendingDown className="h-6 w-6" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200">
                    {trade.symbol}
                  </span>
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-full uppercase ${
                      isShort
                        ? "bg-purple-500/10 text-purple-600 dark:text-purple-400"
                        : "bg-blue-500/10 text-blue-600 dark:text-blue-400"
                    }`}
                  >
                    {trade.type}
                  </span>
                  <span className="text-xs text-slate-400 dark:text-slate-500">
                    #{trade.id}
                  </span>
                  {accountName && (
                    <span className="hidden sm:inline-block text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 border border-slate-200/60 dark:border-slate-700/60 font-medium">
                      {accountName}
                    </span>
                  )}
                  {readOnly && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25 font-bold">
                      <Eye className="h-3 w-3" />
                      <span>Solo Lectura</span>
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-2">
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  <span title={trade.openTime}>{formatTradeTime(trade.openTime)}</span>
                  {trade.holdingTimeMinutes !== undefined && (
                    <span>• {trade.holdingTimeMinutes} min de duración</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="text-right">
                <div
                  className={`text-xl sm:text-2xl font-mono font-bold ${
                    isPositive ? "text-emerald-500" : "text-rose-500"
                  }`}
                >
                  {isPositive ? "+" : "-"}$
                  {Math.abs(trade.netPnl).toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </div>
                <div className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">
                  PnL Neto
                </div>
              </div>

              <button
                onClick={onClose}
                className="p-2 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                aria-label="Cerrar modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Body scrolleable */}
          <div className="p-5 sm:p-6 overflow-y-auto space-y-6 flex-1 text-xs">
            {/* 1. Métricas de Ejecución */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
                <div className="text-[10px] font-semibold uppercase text-slate-400 tracking-wider">
                  Precio Entrada
                </div>
                <div className="text-sm font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {trade.entryPrice > 0 ? trade.entryPrice.toFixed(2) : "-"}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
                <div className="text-[10px] font-semibold uppercase text-slate-400 tracking-wider">
                  Precio Salida
                </div>
                <div className="text-sm font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {trade.exitPrice > 0 ? trade.exitPrice.toFixed(2) : "-"}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
                <div className="text-[10px] font-semibold uppercase text-slate-400 tracking-wider">
                  Contratos / Cant.
                </div>
                <div className="text-sm font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {trade.quantity ?? 1}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
                <div className="text-[10px] font-semibold uppercase text-slate-400 tracking-wider">
                  Comisión
                </div>
                <div className="text-sm font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  ${(trade.commission || 0).toFixed(2)}
                </div>
              </div>
            </div>

            {/* 2. Captura de Pantalla / Gráfico */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <ImageIcon className="h-3.5 w-3.5 text-cyan-500" />
                  <span>Captura del gráfico (opcional)</span>
                </label>
                {!readOnly && (
                  <span className="text-[10px] text-slate-400">
                    Tip: Puedes pegar con <kbd className="px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-800 font-mono">Cmd+V</kbd>
                  </span>
                )}
              </div>

              {!readOnly ? (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="URL de imagen o TradingView (https://www.tradingview.com/x/...)"
                    value={captura.startsWith("data:") ? "[Imagen pegada desde portapapeles]" : captura}
                    onChange={(e) => {
                      if (!captura.startsWith("data:")) {
                        setCaptura(e.target.value);
                      }
                    }}
                    disabled={captura.startsWith("data:")}
                    className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 placeholder:text-slate-400 text-xs focus:ring-1 focus:ring-emerald-500"
                  />
                  <label className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 font-medium cursor-pointer transition-colors shrink-0">
                    <span>Subir Archivo</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </label>
                  {captura && (
                    <button
                      type="button"
                      onClick={() => setCaptura("")}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 transition-colors"
                      title="Eliminar captura"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ) : !captura ? (
                <p className="text-xs text-slate-400 italic">Sin captura registrada para esta operación.</p>
              ) : null}

              {/* Vista previa miniatura de la captura */}
              {captura && (
                <div className="relative mt-2 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-950 max-h-56 group">
                  <img
                    src={captura}
                    alt="Captura del trade"
                    className="w-full h-auto max-h-56 object-contain"
                  />
                  <div className="absolute inset-0 bg-slate-950/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setCapturaPreviewOpen(true)}
                      className="px-3 py-1.5 rounded-lg bg-white/90 dark:bg-slate-900/90 text-slate-800 dark:text-slate-200 font-medium text-xs flex items-center gap-1.5 shadow-lg backdrop-blur-sm cursor-pointer"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                      <span>Ver Completa</span>
                    </button>
                    {!captura.startsWith("data:") && (
                      <a
                        href={captura}
                        target="_blank"
                        rel="noreferrer"
                        className="p-2 rounded-lg bg-white/90 dark:bg-slate-900/90 text-slate-800 dark:text-slate-200 shadow-lg backdrop-blur-sm"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 3. Nota */}
            <div className="space-y-1.5">
              <label className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <BookOpen className="h-3.5 w-3.5 text-amber-500" />
                <span>Nota (opcional)</span>
              </label>
              <textarea
                rows={3}
                placeholder={readOnly ? "Sin notas registradas." : "Lo que quieras recordar de esta operación"}
                value={leccion}
                onChange={(e) => setLeccion(e.target.value)}
                disabled={readOnly}
                className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500 text-xs leading-relaxed resize-y disabled:opacity-85 disabled:cursor-not-allowed"
              />
            </div>
          </div>

          {/* Footer con Guardar */}
          <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {readOnly ? (
                <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <Eye className="h-4 w-4" />
                  <span>Modo solo lectura: Estás auditando una operación ajena.</span>
                </span>
              ) : savedSuccess ? (
                <span className="text-xs font-semibold text-emerald-500 flex items-center gap-1 animate-fadeIn">
                  <Check className="h-4 w-4" />
                  <span>¡Operación guardada con éxito!</span>
                </span>
              ) : (
                <span className="text-[11px] text-slate-400">
                  Los cambios se sincronizan con Supabase y tu diario.
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Cerrar
              </button>
              {!readOnly && (
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-600 text-white shadow-md shadow-emerald-500/20 flex items-center gap-2 disabled:opacity-50 transition-all cursor-pointer"
                >
                  {saving ? (
                    <>
                      <div className="h-3.5 w-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Guardando...</span>
                    </>
                  ) : (
                    <>
                      <Save className="h-3.5 w-3.5" />
                      <span>Guardar Cambios</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Modal Pantalla Completa de la Imagen */}
      {capturaPreviewOpen && captura && (
        <div
          onClick={() => setCapturaPreviewOpen(false)}
          className="fixed inset-0 z-60 bg-black/90 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn"
        >
          <button
            onClick={() => setCapturaPreviewOpen(false)}
            className="absolute top-4 right-4 p-2 rounded-xl bg-slate-800 text-white hover:bg-slate-700"
          >
            <X className="h-6 w-6" />
          </button>
          <img
            src={captura}
            alt="Captura ampliada"
            className="max-w-[95vw] max-h-[92vh] object-contain rounded-lg shadow-2xl"
          />
        </div>
      )}
    </>,
    document.body
  );
}
