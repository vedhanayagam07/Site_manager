"use client";

import React, { useRef, useState } from "react";
import { Camera, Image as ImageIcon, X, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface CapturedPhoto {
  dataUrl: string;
  name: string;
  sizeBytes: number;
}

interface CameraCaptureProps {
  label?: string;
  description?: string;
  onPhotoCaptured: (photo: CapturedPhoto | null) => void;
  currentPhoto?: CapturedPhoto | null;
  className?: string;
}

/**
 * Mobile-first Camera and Photo Attachment component.
 * Uses native HTML5 capture="environment" for rear camera on mobile devices,
 * with graceful file picker fallback on desktop. Includes client-side resize
 * to protect bandwidth and prevent storage bloat.
 */
export function CameraCapture({
  label = "Attach Site Photo / Delivery Slip",
  description = "Take a photo with your mobile camera or upload from gallery",
  onPhotoCaptured,
  currentPhoto,
  className = "",
}: CameraCaptureProps) {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<CapturedPhoto | null>(currentPhoto ?? null);
  const [isProcessing, setIsProcessing] = useState(false);

  async function processFile(file: File) {
    setIsProcessing(true);
    try {
      const img = new Image();
      const reader = new FileReader();

      reader.onload = (e) => {
        img.src = e.target?.result as string;
        img.onload = () => {
          // Resize image to max 1280px width/height to keep payload under 250KB
          const canvas = document.createElement("canvas");
          let width = img.width;
          let height = img.height;
          const maxDim = 1280;

          if (width > height && width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else if (height > maxDim) {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }

          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx?.drawImage(img, 0, 0, width, height);

          const compressedDataUrl = canvas.toDataURL("image/jpeg", 0.75);
          const captured: CapturedPhoto = {
            dataUrl: compressedDataUrl,
            name: file.name || `photo-${Date.now()}.jpg`,
            sizeBytes: Math.round((compressedDataUrl.length * 3) / 4),
          };

          setPhoto(captured);
          onPhotoCaptured(captured);
          setIsProcessing(false);
        };
      };

      reader.readAsDataURL(file);
    } catch (err) {
      console.error("[CameraCapture] Error processing photo:", err);
      setIsProcessing(false);
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      processFile(file);
    }
  }

  function handleRemove() {
    setPhoto(null);
    onPhotoCaptured(null);
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    if (galleryInputRef.current) galleryInputRef.current.value = "";
  }

  return (
    <div className={`space-y-2 ${className}`}>
      {label && (
        <label className="block text-xs font-semibold text-[#5D4037]">
          {label}
        </label>
      )}

      {photo ? (
        <div className="relative overflow-hidden rounded-xl border border-[rgba(111,78,55,0.20)] bg-[rgba(255,251,245,0.75)] backdrop-blur-md p-2 sm:p-3">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={photo.dataUrl}
              alt="Captured document"
              className="h-16 w-16 shrink-0 rounded-lg object-cover border border-[rgba(111,78,55,0.20)] shadow-xs"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#2D1B14]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#047857] shrink-0" />
                <span className="truncate">{photo.name}</span>
              </div>
              <p className="mt-0.5 text-[11px] text-[#6F4E37]">
                Compressed: {(photo.sizeBytes / 1024).toFixed(0)} KB · Ready to save
              </p>
            </div>
            <button
              type="button"
              onClick={handleRemove}
              aria-label="Remove photo"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-600/25 bg-red-500/10 text-[#B91C1C] hover:bg-red-500/20 transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-xl border border-dashed border-[rgba(111,78,55,0.28)] bg-[rgba(255,251,245,0.58)] backdrop-blur-sm p-4 text-center transition-colors hover:border-[#6D28D9]/45">
          {/* Hidden HTML5 camera and file inputs */}
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleFileChange}
            className="hidden"
          />
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
          />

          <p className="text-xs text-[#6F4E37]">{description}</p>

          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => cameraInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#6D28D9]/25 bg-[#6D28D9]/12 px-3 py-2 text-xs font-bold text-[#5B21B6] shadow-xs hover:bg-[#6D28D9]/20 transition-colors cursor-pointer"
            >
              <Camera className="h-3.5 w-3.5" />
              {isProcessing ? "Processing…" : "Take Photo (Camera)"}
            </button>

            <button
              type="button"
              disabled={isProcessing}
              onClick={() => galleryInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[rgba(111,78,55,0.22)] bg-[rgba(255,252,247,0.85)] px-3 py-2 text-xs font-semibold text-[#2D1B14] shadow-xs hover:bg-[#F3E8D8] transition-colors cursor-pointer"
            >
              <ImageIcon className="h-3.5 w-3.5" />
              Upload from Files
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

