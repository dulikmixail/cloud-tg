import { resolve } from 'node:path';

import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'export',
  trailingSlash: true,
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  webpack(config: { module: { rules: unknown[] } }, { isServer }) {
    if (!isServer) {
      config.module.rules.push({
        test: /[\\/]@fuman[\\/]utils[\\/]encodings[\\/]base64\.[cm]?js$/u,
        loader: resolve('src/infrastructure/telegram/browser-base64-loader.mjs'),
      });
    }
    return config;
  },
};

export default config;
