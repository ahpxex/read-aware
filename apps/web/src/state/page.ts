import { createContext, useContext } from "react";
import type { TopNav } from "./ui";

/**
 * The page a component stands on. What a page is looking at (its order, its
 * selection, the group shown alone) belongs to the page, so two pages made of
 * the same parts do not move each other.
 */
export const PageContext = createContext<TopNav>("shelf");

export const usePage = (): TopNav => useContext(PageContext);

/** The name of a plugin's page among the app's (`plugin:<contribution key>`). */
export const pluginPage = (key: string): TopNav => `plugin:${key}`;
