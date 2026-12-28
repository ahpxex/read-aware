/** Proposes a turn of the open conversation in each way a plugin can; only the reader's answer starts one. */

const QUESTION = "What should I read after this one?";

export default {
  activate(ctx) {
    const { queries, commands } = ctx.domains.conversations;
    const propose = (id, title, request) =>
      ctx.contributions.commands.register({
        id,
        title,
        run: async () => {
          const { selectedGlobalThreadId } = await queries.runtime();
          await commands.requestTurn({ target: { kind: "global", id: selectedGlobalThreadId }, ...request });
        },
      });
    propose("draft", "Propose a draft", { action: "draft", text: QUESTION });
    propose("send", "Propose a message", { action: "send", text: QUESTION });
    propose("retry", "Propose another answer", { action: "retry" });
  },
};
