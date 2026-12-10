import { useEffect, useRef, useState } from "react";
import { INTAKE_SIGNATURE_MAX_CHARS, type IntakeSignature, type IntakeSignatureOption } from "@nmbm/shared";

// A consent's signature (Cameron, 2026-12-09: "both types of
// signatures"). Typed is the person's full name; drawn is a finger or
// stylus on the screen, or a mouse. Which the consent takes is set in
// the builder; "either" lets the person choose.
export function SignatureField({
  itemId,
  option,
  value,
  onChange,
  signer,
  disabled,
}: {
  itemId: string;
  option: IntakeSignatureOption;
  value: IntakeSignature | undefined;
  onChange: (value: IntakeSignature | null) => void;
  // Who is signing, for the wording: "the participant" at the desk, "you"
  // on the kiosk or a link.
  signer: "participant" | "self";
  disabled?: boolean;
}) {
  const [kind, setKind] = useState<"typed" | "drawn">(value?.kind ?? (option === "typed" ? "typed" : "drawn"));
  const id = `sig-${itemId}`;
  const who = signer === "self" ? "your" : "the participant's";
  if (option === "none") return null;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-ds-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span id={`${id}-label`} className="text-sm font-medium text-ds-ink">
          Signature<span className="text-state-alert"> *</span>
        </span>
        {option === "either" && !disabled && (
          <div role="radiogroup" aria-label="How to sign" className="flex gap-1">
            {(["drawn", "typed"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => {
                  setKind(k);
                  if (value && value.kind !== k) onChange(null);
                }}
                className={`nmbm-btn nmbm-btn--sm ${kind === k ? "nmbm-btn--dark" : "nmbm-btn--secondary"}`}
              >
                {k === "drawn" ? "Draw" : "Type"}
              </button>
            ))}
          </div>
        )}
      </div>
      {kind === "typed" ? (
        <TypedSignature
          id={id}
          name={value?.kind === "typed" ? (value.typedName ?? "") : ""}
          label={`Type ${who} full name to sign`}
          onChange={(name) => onChange(name.trim() ? { itemId, kind: "typed", typedName: name } : null)}
          disabled={disabled}
        />
      ) : (
        <DrawnSignature
          label={signer === "self" ? "Sign here with your finger or a mouse" : "The participant signs here with a finger or a mouse"}
          image={value?.kind === "drawn" ? (value.image ?? null) : null}
          onChange={(image) => onChange(image ? { itemId, kind: "drawn", image } : null)}
          disabled={disabled}
        />
      )}
    </div>
  );
}

function TypedSignature({
  id,
  name,
  label,
  onChange,
  disabled,
}: {
  id: string;
  name: string;
  label: string;
  onChange: (name: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-ds-muted">
        {label}
      </label>
      <input
        id={id}
        value={name}
        maxLength={200}
        autoComplete="off"
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="nmbm-control"
      />
      {/* The name as it will read on the consent: typed, in a hand. */}
      {name.trim() && (
        <p aria-hidden className="border-b border-ds-border pb-1 font-serif text-2xl italic text-ds-ink">
          {name}
        </p>
      )}
    </div>
  );
}

// A canvas the width of its box. Strokes are drawn as the pointer moves
// and the PNG is taken when a stroke ends, so what's sent is what was
// seen. The canvas is sized to the screen's pixel density, so a
// signature on a tablet isn't blurred, within the server's size cap.
function DrawnSignature({
  label,
  image,
  onChange,
  disabled,
}: {
  label: string;
  image: string | null;
  onChange: (image: string | null) => void;
  disabled?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [empty, setEmpty] = useState(!image);
  const [tooBig, setTooBig] = useState(false);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = c.getBoundingClientRect();
    c.width = Math.round(width * scale);
    c.height = Math.round(height * scale);
    const ctx = c.getContext("2d")!;
    ctx.scale(scale, scale);
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#111827";
    // A signature already given (the participant scrolled away and back)
    // is put back on the pad.
    if (image) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, width, height);
      img.src = image;
    }
    // Only on mount: redrawing on every change would fight the pen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    last.current = point(e);
    // A tap is a dot.
    const ctx = e.currentTarget.getContext("2d")!;
    ctx.beginPath();
    ctx.arc(last.current.x, last.current.y, 1, 0, Math.PI * 2);
    ctx.fillStyle = "#111827";
    ctx.fill();
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || !last.current) return;
    const ctx = e.currentTarget.getContext("2d")!;
    const p = point(e);
    ctx.beginPath();
    ctx.moveTo(last.current.x, last.current.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last.current = p;
  }
  function up() {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    const data = canvas.current!.toDataURL("image/png");
    const fits = data.length <= INTAKE_SIGNATURE_MAX_CHARS;
    setTooBig(!fits);
    setEmpty(false);
    onChange(fits ? data : null);
  }
  function clear() {
    const c = canvas.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
    setTooBig(false);
    onChange(null);
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-ds-muted">{label}</span>
      <div className="relative">
        <canvas
          ref={canvas}
          role="img"
          aria-label={empty ? "Signature pad, empty" : "Signature pad, signed"}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          // touch-action none: a finger signs rather than scrolls the page.
          className={`h-36 w-full touch-none rounded-md border-2 border-dashed bg-white ${
            disabled ? "border-ds-border opacity-60" : "border-ds-control cursor-crosshair"
          }`}
        />
        {empty && (
          <span aria-hidden className="pointer-events-none absolute bottom-3 left-4 right-4 border-b border-ds-border text-xs text-ds-muted">
            ✕
          </span>
        )}
      </div>
      <div className="flex items-center gap-3">
        {!disabled && !empty && (
          <button type="button" onClick={clear} className="text-xs text-ds-muted underline underline-offset-2 hover:text-ds-ink">
            Clear and sign again
          </button>
        )}
        {tooBig && <span className="text-xs text-state-alert">That didn't fit. Clear it and sign a little smaller.</span>}
      </div>
    </div>
  );
}
