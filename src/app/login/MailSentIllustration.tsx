"use client";

import dynamic from "next/dynamic";

// dynamic + ssr:false: the WASM canvas renderer (dotlottie-web) has no
// business running server-side, and this keeps it out of the initial
// /login bundle. LoginForm mounts this (hidden via CSS, not conditionally
// rendered) as soon as the email field is focused, well before submit, so
// the JS chunk + WASM binary + .lottie asset are already loaded by the time
// "sent" reveals it -- freezeOnOffscreen pauses its render loop while
// hidden so the early mount doesn't cost CPU in the meantime.
const DotLottieReact = dynamic(
  () => import("@lottiefiles/dotlottie-react").then((m) => m.DotLottieReact),
  { ssr: false }
);

export function MailSentIllustration({ className }: { className?: string }) {
  return (
    <DotLottieReact
      src="/lottie/figure-message-sent.lottie"
      className={className}
      loop
      autoplay
      renderConfig={{ freezeOnOffscreen: true, autoResize: true }}
      layout={{ fit: "contain", align: [0.5, 0.5] }}
    />
  );
}
