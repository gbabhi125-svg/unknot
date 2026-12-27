import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  async rewrites() {
    // On Vercel, api/index.py is a Python function. On your own machine, run it with uvicorn.
    const to = process.env.VERCEL ? "/api/index" : "http://127.0.0.1:8000/api/:path*";
    return [{ source: "/api/:path*", destination: to }];
  },
};

export default config;
