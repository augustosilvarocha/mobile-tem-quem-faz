const { AndroidConfig, withAndroidManifest, withInfoPlist } = require("expo/config-plugins");
const { isDevelopmentBuild } = require("../config/api-url");

// The SDK 54 debug manifest permits local HTTP. Release uses this main manifest.
module.exports = function withHttpApi(config) {
  config = withAndroidManifest(config, (config) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(
      config.modResults
    );
    application.$["android:usesCleartextTraffic"] = "false";
    return config;
  });
  const allowLocalNetworking = isDevelopmentBuild(process.env);
  return withInfoPlist(config, (config) => {
    config.modResults.NSAppTransportSecurity = {
      ...config.modResults.NSAppTransportSecurity,
      NSAllowsArbitraryLoads: false,
      NSAllowsArbitraryLoadsInMedia: false,
      NSAllowsArbitraryLoadsInWebContent: false,
      NSAllowsLocalNetworking: allowLocalNetworking,
      ...(!allowLocalNetworking ? { NSExceptionDomains: {} } : {}),
    };
    return config;
  });
};
