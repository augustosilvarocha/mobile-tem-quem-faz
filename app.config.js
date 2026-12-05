const { resolveApiUrl, isDevelopmentBuild } = require("./config/api-url");

module.exports = ({ config }) => {
  // Fail before producing a release artifact; __DEV__ enforces this again at runtime.
  resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, isDevelopmentBuild(process.env));
  const mapsKey = (
    process.env.GOOGLE_MAPS_API_KEY ||
    config.android?.config?.googleMaps?.apiKey ||
    ""
  ).trim();

  return {
    ...config,
    android: mapsKey
      ? {
          ...config.android,
          config: {
            ...config.android?.config,
            googleMaps: { ...config.android?.config?.googleMaps, apiKey: mapsKey },
          },
        }
      : config.android,
    extra: {
      ...config.extra,
      googleMapsAndroidEnabled: Boolean(mapsKey),
    },
  };
};
