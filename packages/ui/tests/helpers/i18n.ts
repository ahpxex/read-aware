// Preloaded by bunfig.toml: the shared controls translate their built-in
// labels through the "ui" namespace, which the app supplies at run time. The
// suites get the English strings they assert on, so a control's accessible
// name reads as it does in the app.
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

await i18next.use(initReactI18next).init({
  lng: "en",
  ns: ["ui"],
  defaultNS: "ui",
  resources: {
    en: {
      ui: {
        tabs: "Tabs",
        progress: "Progress",
        remove: "Remove {{name}}",
        info: "About",
        date: { year: "Year", month: "Month", day: "Day" },
      },
    },
  },
  interpolation: { escapeValue: false },
});
