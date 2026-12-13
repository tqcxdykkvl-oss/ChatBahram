import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, PointerEvent } from "react";
import { ImagePlus, LoaderCircle, Move, ZoomIn } from "lucide-react";

type ProfileCoverProps = {
  username: string;
  src: string | null;
  isOwn: boolean;
  saving: boolean;
  onSave: (croppedImage: Blob) => Promise<void>;
};

type BackingSize = { width: number; height: number };
type CropImage = HTMLImageElement;
const COVER_BACKING_WIDTH = 1200;

function drawCoverCrop(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  zoom: number,
  offset: { x: number; y: number },
) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const width = canvas.width;
  const height = canvas.height;
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * zoom;
  const drawWidth = image.naturalWidth * scale;
  const drawHeight = image.naturalHeight * scale;
  const maxX = Math.max(0, (drawWidth - width) / 2);
  const maxY = Math.max(0, (drawHeight - height) / 2);
  offset.x = Math.min(maxX, Math.max(-maxX, offset.x));
  offset.y = Math.min(maxY, Math.max(-maxY, offset.y));
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(
    image,
    (width - drawWidth) / 2 + offset.x,
    (height - drawHeight) / 2 + offset.y,
    drawWidth,
    drawHeight,
  );
}

export function ProfileCover({ username, src, isOwn, saving, onSave }: ProfileCoverProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<CropImage | null>(null);
  const offsetRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const [backingSize, setBackingSize] = useState<BackingSize>({
    width: COVER_BACKING_WIDTH,
    height: Math.round(COVER_BACKING_WIDTH / 3),
  });
  const [pickedUrl, setPickedUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const imageSrc = pickedUrl ?? src;

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0]?.contentRect ?? { width: 0, height: 0 };
      if (!width || !height) return;
      const next = {
        width: COVER_BACKING_WIDTH,
        height: Math.max(1, Math.round(COVER_BACKING_WIDTH * height / width)),
      };
      setBackingSize(previous => {
        if (previous.width === next.width && previous.height === next.height) return previous;
        offsetRef.current = {
          x: offsetRef.current.x * next.width / previous.width,
          y: offsetRef.current.y * next.height / previous.height,
        };
        return next;
      });
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!imageSrc) {
      imageRef.current = null;
      setReady(false);
      return;
    }
    const image = new Image() as CropImage;
    image.crossOrigin = "anonymous";
    image.onload = () => {
      imageRef.current = image;
      offsetRef.current = { x: 0, y: 0 };
      setZoom(1);
      setReady(true);
    };
    image.onerror = () => { setReady(false); setError("تعذر فتح الصورة"); };
    image.src = imageSrc;
    return () => { image.onload = null; image.onerror = null; };
  }, [imageSrc]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const image = imageRef.current;
    if (!canvas || !image || !ready) return;
    drawCoverCrop(canvas, image, zoom, offsetRef.current);
  }, [imageSrc, ready, zoom, backingSize]);

  useEffect(() => () => {
    if (pickedUrl) URL.revokeObjectURL(pickedUrl);
  }, [pickedUrl]);

  const chooseImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError("");
    if (!file.type.startsWith("image/")) {
      setError("اختر صورة بصيغة مدعومة");
      event.target.value = "";
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    setPickedUrl(previous => {
      if (previous) URL.revokeObjectURL(previous);
      return nextUrl;
    });
    event.target.value = "";
  };

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!isOwn || !ready || saving) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY };
  };

  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const ratioX = event.currentTarget.width / bounds.width;
    const ratioY = event.currentTarget.height / bounds.height;
    offsetRef.current.x += (event.clientX - dragRef.current.x) * ratioX;
    offsetRef.current.y += (event.clientY - dragRef.current.y) * ratioY;
    dragRef.current = { x: event.clientX, y: event.clientY };
    const image = imageRef.current;
    if (!image) return;
    drawCoverCrop(event.currentTarget, image, zoom, offsetRef.current);
  };

  const save = async () => {
    const canvas = canvasRef.current;
    const image = imageRef.current;
    if (!canvas || !image || !ready || !pickedUrl || saving) return;
    setError("");
    try {
      const width = canvas.width;
      const height = canvas.height;
      const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * zoom;
      const sourceWidth = width / scale;
      const sourceHeight = height / scale;
      const sourceX = (image.naturalWidth - sourceWidth) / 2 - offsetRef.current.x / scale;
      const sourceY = (image.naturalHeight - sourceHeight) / 2 - offsetRef.current.y / scale;
      const output = document.createElement("canvas");
      output.width = width;
      output.height = height;
      const context = output.getContext("2d");
      if (!context) throw new Error("تعذر تجهيز الصورة");
      context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
      const blob = await new Promise<Blob>((resolve, reject) => {
        output.toBlob(result => result ? resolve(result) : reject(new Error("تعذر تجهيز الصورة")), "image/jpeg", 0.92);
      });
      await onSave(blob);
      setPickedUrl(null);
    } catch {
      setError("تعذر حفظ الصورة، حاول مرة أخرى");
    }
  };

  return (
    <section className="relative w-full" style={{ height: "calc(82dvh / 3)" }} dir="rtl" aria-label={`غلاف ${username}`}>
      <div ref={frameRef} className="absolute inset-0 w-full overflow-hidden border-b border-stone-200">
        {imageSrc ? (
          <canvas
            ref={canvasRef}
            width={backingSize.width}
            height={backingSize.height}
            aria-label="معاينة قص الغلاف"
            className={`profile-cover-frame block touch-none ${isOwn && ready ? "cursor-grab active:cursor-grabbing" : "cursor-default"}`}
            data-testid="canvas-profile-cover"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => { dragRef.current = null; }}
            onPointerCancel={() => { dragRef.current = null; }}
          />
        ) : (
          <div className="profile-cover-frame bg-white" aria-label="غلاف فارغ" data-testid="cover-profile-empty" />
        )}
        {isOwn && !pickedUrl && (
          <button type="button" data-testid="button-profile-cover-edit" onClick={() => inputRef.current?.click()}
            className="absolute bottom-3 left-3 inline-flex items-center gap-2 rounded-full border border-white/70 bg-white/90 px-3 py-2 text-xs font-semibold text-stone-700 shadow-sm transition hover:bg-white">
            <ImagePlus className="h-4 w-4" /> تغيير الغلاف
          </button>
        )}
        {isOwn && pickedUrl && ready && (
          <span className="pointer-events-none absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-stone-950/65 px-2.5 py-1 text-[11px] text-white">
            <Move className="h-3 w-3" /> اسحب الصورة لضبطها
          </span>
        )}
        {!ready && imageSrc && (
          <div className="absolute inset-0 flex items-center justify-center bg-stone-100 text-xs text-stone-500">
            {error || "جار تجهيز الصورة"}
          </div>
        )}
      </div>
      {isOwn && (
        <>
          <input ref={inputRef} data-testid="input-profile-cover" type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={chooseImage} />
          {pickedUrl && (
            <div className="absolute left-2 right-2 top-2 z-30 flex items-center gap-2 rounded-lg border border-stone-200 bg-white/95 px-2 py-1.5 shadow-sm">
              <ZoomIn className="h-4 w-4 shrink-0 text-stone-500" />
              <input data-testid="input-profile-cover-zoom" aria-label="تكبير الصورة" type="range" min="1" max="3" step="0.01" value={zoom}
                onChange={event => setZoom(Number(event.target.value))} className="profile-cover-zoom min-w-0 flex-1" />
              <button type="button" onClick={() => { setPickedUrl(null); setError(""); }}
                data-testid="button-profile-cover-cancel" className="text-xs text-stone-500 hover:text-stone-800">إلغاء</button>
              <button type="button" onClick={save} disabled={saving || !ready} data-testid="button-profile-cover-save"
                className="inline-flex min-w-[82px] items-center justify-center gap-1.5 rounded-lg bg-[hsl(var(--primary))] px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-60">
                {saving ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : null}
                {saving ? "جار الحفظ" : "حفظ"}
              </button>
            </div>
          )}
          {error && pickedUrl && <p className="absolute left-2 right-2 top-[52px] z-30 rounded bg-white/95 px-3 py-1.5 text-xs text-red-700 shadow-sm" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
