/**
 * Question Ideas: questions worth asking of a kind of book, behind the "+" of a
 * chat's message field. The one chosen is written into the field; the reader
 * sends it, or changes it first.
 */
import type { PluginContext, PluginListView, PluginModule } from "@read-aware/plugin-types";
import { ACROSS_BOOKS, BOOK_SETS, inLocale, type QuestionSet } from "./sets";
import { STRINGS } from "./strings";

/** The kind a book was last asked as: next time its questions are there at once. */
const kindKey = (bookId: string) => `kind:${bookId}`;

function questionsOf(ctx: PluginContext, set: QuestionSet, chosen: () => void = () => {}): PluginListView {
  return {
    kind: "list",
    title: inLocale(set.title, ctx.locale),
    items: inLocale(set.questions, ctx.locale).map((question, index) => ({
      id: String(index),
      title: question,
      onSelect: () => {
        chosen();
        return { draft: question };
      },
    })),
  };
}

const plugin: PluginModule = {
  activate(ctx) {
    const rememberKind = (bookId: string, kind: string) => {
      ctx.services.storage.set(kindKey(bookId), kind).catch((error: unknown) => {
        // The question is asked all the same; only next time the kind is to be chosen again.
        console.warn("Question Ideas: a book's kind was not kept", error);
      });
    };
    const kindsFor = (bookId: string): PluginListView => ({
      kind: "list",
      title: inLocale(STRINGS.which, ctx.locale),
      items: BOOK_SETS.map((set) => ({
        id: set.id,
        icon: set.icon,
        title: inLocale(set.title, ctx.locale),
        // Looking at a kind settles nothing; asking one of its questions does.
        onSelect: () => ({
          view: questionsOf(ctx, set, () => rememberKind(bookId, set.id)),
        }),
      })),
    });

    const { default: title, ...translations } = STRINGS.title;
    ctx.contributions.composerActions.register({
      id: "questions",
      title: { default: title, translations },
      icon: "lightbulb",
      run: ({ book }) => {
        if (!book) return { view: questionsOf(ctx, ACROSS_BOOKS) };
        const asked = ctx.services.storage.get<string>(kindKey(book.id));
        const set = BOOK_SETS.find(({ id }) => id === asked);
        if (!set) return { view: kindsFor(book.id) };
        return {
          view: {
            ...questionsOf(ctx, set),
            actions: [
              { id: "other", label: inLocale(STRINGS.other, ctx.locale), run: () => ({ view: kindsFor(book.id) }) },
            ],
          },
        };
      },
    });
  },
};

export default plugin;
