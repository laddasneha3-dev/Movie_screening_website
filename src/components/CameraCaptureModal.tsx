import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, RotateCcw, X } from 'lucide-react';

interface CameraCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCapture: (dataUrl: string, label: string) => void;
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  isOpen,
  onClose,
  onCapture,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      stopStream();
      setCapturedUrl(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setStarting(true);
    setError(null);

    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 960 } },
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(
            'Camera permission was denied or no camera was detected. Use "Choose Screenshot / File" instead.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setStarting(false);
      });

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSnap = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    setCapturedUrl(dataUrl);
  };

  const handleConfirm = () => {
    if (!capturedUrl) return;
    stopStream();
    onCapture(capturedUrl, `camera-payment-${Date.now()}.jpg`);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="bg-white border border-[#DFD7C8] rounded-xl max-w-lg w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-[#EDE7DA] flex items-center justify-between">
          <div>
            <h3 className="text-lg font-display font-semibold text-[#171513]">
              Take Photo of Payment Screen
            </h3>
            <p className="text-xs text-[#6E675F]">
              Point your camera at your friend&apos;s payment confirmation screen.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            className="p-1.5 text-[#6E675F] hover:text-[#171513]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {error ? (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg text-sm text-rose-800">
              {error}
            </div>
          ) : capturedUrl ? (
            <div className="space-y-4">
              <div className="rounded-lg overflow-hidden border border-[#DFD7C8] bg-black">
                <img
                  src={capturedUrl}
                  alt="Captured payment proof"
                  referrerPolicy="no-referrer"
                  className="w-full max-h-80 object-contain mx-auto"
                />
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setCapturedUrl(null)}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-[#FAF8F3] border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg hover:bg-[#EFEAE0]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Retake</span>
                </button>
                <button
                  type="button"
                  onClick={handleConfirm}
                  className="inline-flex items-center gap-2 px-5 py-2 bg-[#143628] text-white text-xs font-medium rounded-lg hover:bg-[#0E271D]"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Use This Photo</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg overflow-hidden border border-[#DFD7C8] bg-black aspect-[4/3] relative flex items-center justify-center">
                <video
                  ref={videoRef}
                  className="w-full h-full object-cover"
                  muted
                  playsInline
                />
                {starting && (
                  <p className="absolute text-xs text-white/80">Starting camera...</p>
                )}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleSnap}
                  disabled={starting}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50"
                >
                  <Camera className="w-4 h-4" />
                  <span>Capture Photo</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
