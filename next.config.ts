import type { NextConfig } from "next";

/**
 * `NEXT_OUTPUT=standalone` is set by the Dockerfile so the container image ships
 * only the files it actually needs. Left unset (local dev, `npm start`, and the
 * platform preview) the build behaves exactly like the default.
 */
const nextConfig: NextConfig = {
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const } : {}),
};

export default nextConfig;
