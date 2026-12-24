/** @type {import('next').NextConfig} */
const API = process.env.PYLAB_API_URL || 'http://127.0.0.1:4000';

const nextConfig = {
  reactStrictMode: false,
  poweredByHeader: false,
  output: 'standalone',
  images: { unoptimized: true },
  // Fully offline: no telemetry, no remote fonts or images
  async rewrites() {
    // In production nginx (or scripts/gateway.mjs) routes /api, /socket.io and /jupyter to the API.
    // These rewrites make `next dev` / `next start` usable on their own as well.
    return [
      { source: '/api/:path*', destination: `${API}/api/:path*` },
      { source: '/jupyter/:path*', destination: `${API}/jupyter/:path*` },
    ];
  },
};

export default nextConfig;
