const { withGradleProperties } = require("@expo/config-plugins");

module.exports = function withKotlinVersion(config) {
  return withGradleProperties(config, (config) => {
    config.modResults = config.modResults.filter(
      (item) => item.type !== "property" || item.key !== "android.kotlinVersion"
    );
    config.modResults.push({
      type: "property",
      key: "android.kotlinVersion",
      value: "1.9.25",
    });

    return config;
  });
};
