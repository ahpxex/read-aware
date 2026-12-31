import type { ContextActionInput, RegisteredContextAction } from "./plugin-types";
import { actionEnabled, actionVisible } from "./plugin-action-state";
import { contributionText } from "@/i18n/plugin-text";
import { renderPluginIcon } from "./plugin-icons";
import { runPluginContribution } from "./run-result";

/** What a plugin is told of the target. Never a LibraryBook or Collection wholesale across the Worker boundary. */
function publicTarget(input: ContextActionInput): ContextActionInput {
  const publicBook = ({ id, title, author }: { id: string; title: string; author?: string }) => ({ id, title, author });
  switch (input.surface) {
    case "book":
      return { surface: "book", book: publicBook(input.book) };
    case "books":
      return { surface: "books", books: input.books.map(publicBook) };
    case "collection":
      return { surface: "collection", collection: { id: input.collection.id, name: input.collection.name } };
  }
}

export function contextActionItems(actions: RegisteredContextAction[], input: ContextActionInput) {
  const target = publicTarget(input);
  return actions
    .filter((action) => action.surface === target.surface && actionVisible(action))
    .map((action) => ({
      label: contributionText(action.title),
      icon: renderPluginIcon(action.icon, 15),
      disabled: !actionEnabled(action),
      checked: action.state?.checked,
      onClick: () => {
        void runPluginContribution(action.pluginId, action.pluginName, () => action.run(structuredClone(target)), {
          presentation: action.presentation,
          owner: action.run,
        });
      },
    }));
}
