// Story tests (vitest.config.ts) render each story with the same project
// annotations Storybook's preview applies, including the a11y addon's checks.
import * as a11yAddonAnnotations from "@storybook/addon-a11y/preview";
import { setProjectAnnotations } from "@storybook/react-vite";
import * as projectAnnotations from "./preview";

setProjectAnnotations([a11yAddonAnnotations, projectAnnotations]);
