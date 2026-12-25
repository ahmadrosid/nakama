/**
 * Asks the person once per chat before its coding agent builds or launches.
 * The answer lasts until the app closes.
 */
export function createApprovals(ask, onRefused) {
  const chats = new Map();

  return {
    /** The person allows a chat they refused before. */
    allow(id) {
      const chat = chats.get(id);

      // Only the dialog answers a request that is still open.
      if (chat?.allowed !== false) {
        return false;
      }

      chat.allowed = true;

      return true;
    },

    pending: (id) => {
      const chat = chats.get(id);

      return Boolean(chat) && chat.allowed === undefined;
    },

    /** The agent that may not build in this chat, or null. */
    refused: (id) => {
      const chat = chats.get(id);

      return chat?.allowed === false ? chat.label : null;
    },

    /** Resolves once the person allowed it. Calls share one open dialog. */
    async wait(id, label, root) {
      let chat = chats.get(id);

      if (!chat) {
        chat = { label };
        chats.set(id, chat);
        chat.answer = Promise.resolve(ask({ label, root })).then(
          (allowed) => {
            chat.allowed ??= allowed === true;
          },
          (error) => {
            console.error("Cannot ask to run the build", error);
            chat.allowed ??= false;
          }
        );
        void chat.answer.then(() => {
          if (!chat.allowed) {
            onRefused(id);
          }
        });
      }

      await chat.answer;

      if (!chat.allowed) {
        throw new Error(
          "The person did not allow builds and launches in this chat. Do not ask again. They can allow it in the Simulator panel."
        );
      }
    },
  };
}
