import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

// Without-nonce CSP (node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md)
// -- nonce-based CSP would force every page into dynamic rendering, which
// isn't worth the tradeoff here. 'wasm-unsafe-eval' + the jsdelivr connect-src
// are for dotlottie-web's WASM renderer (src/app/login/MailSentIllustration.tsx);
// 'unsafe-inline' on style-src covers Tailwind/Next's inline styles and this
// app's own inline `style={{...}}` usage (e.g. login page.tsx's panel background).
const cspHeader = `
  default-src 'self';
  script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""};
  style-src 'self' 'unsafe-inline';
  img-src 'self' blob: data:;
  font-src 'self' data:;
  connect-src 'self' https://cdn.jsdelivr.net;
  object-src 'none';
  base-uri 'self';
  form-action 'self';
  frame-ancestors 'none';
  upgrade-insecure-requests;
`
  .replace(/\s{2,}/g, " ")
  .trim();

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: cspHeader },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
};

export default nextConfig;
