import { Button } from "formafui/react";
import { useEffect, useRef } from "react";
import { Brand } from "./common";

function Landscape() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    function draw() {
      const w = innerWidth,
        h = innerHeight,
        scale = Math.min(devicePixelRatio, 2);
      canvas.width = w * scale;
      canvas.height = h * scale;
      ctx.scale(scale, scale);
      let seed = 5;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < (w * h) / 450; i++) {
        ctx.fillStyle = "rgba(210,255,190," + random() * 0.38 + ")";
        ctx.fillRect(random() * w, random() * h, random() * 1.7, 0.95);
      }
      const tau = Math.PI * 2;
      for (let layer = 0; layer < 3; layer++) {
        for (let j = 0; j < 68; j++) {
          ctx.beginPath();
          const t = j / 67;
          for (let x = -2; x < w + 4; x += 3) {
            const u = x / w;
            const y =
              0.65 +
              0.135 * layer +
              t * 0.36 +
              (0.09 + 0.04 * layer) *
                Math.sin(tau * (u * 1.04 + 0.76 + layer * 0.37 + t * 0.17)) +
              0.048 * Math.cos(tau * (u * 2.35 + layer * 0.38 - t * 0.67)) +
              0.012 * Math.sin(tau * (u * 4.6 - 0.42 + t * 1.2)) +
              0.04 * Math.sin(tau * (u * 0.48 + t * 0.23));
            ctx.lineTo(x, y * h);
          }
          ctx.lineWidth = 0.85;
          ctx.strokeStyle = `rgba(${130 + layer * 11},244,${160 - layer * 20},${(0.53 - t * 0.49) * (0.42 + layer * 0.27)})`;
          ctx.stroke();
          if (!j) {
            ctx.lineTo(w, h);
            ctx.lineTo(0, h);
            ctx.closePath();
            ctx.fillStyle = "#09100d";
            ctx.fill();
          }
        }
      }
    }
    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, []);
  return <canvas aria-hidden="true" ref={ref} />;
}

export default function Login() {
  const reason = new URLSearchParams(location.search).get("login");
  return (
    <main className="login">
      <Landscape />
      <div className="entry">
        <h1>
          <Brand />
        </h1>
        <p>Your personal feed reader</p>
        <form method="post" action="/auth/google">
          <Button type="submit" className="google" size="lg">
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5 5 0 0 1-2.2 3.32v2.77h3.57c2.09-1.92 3.27-4.74 3.27-8.1Z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.65l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.11a6.6 6.6 0 0 1 0-4.22V7.05H2.18a11 11 0 0 0 0 9.9z"
              />
              <path
                fill="#EA4335"
                d="M12 5.36c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.58 10.58 0 0 0 12 1a11 11 0 0 0-9.82 6.05l3.66 2.84C6.71 7.29 9.14 5.36 12 5.36Z"
              />
            </svg>
            Sign in with Google
          </Button>
        </form>
        {reason && (
          <div role="alert">
            {reason === "denied"
              ? "This account does not have access."
              : reason === "setup"
                ? "Google sign in is awaiting configuration."
                : "Sign in failed. Please try again."}
          </div>
        )}
      </div>
    </main>
  );
}
