import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ConversationTarget } from "@read-aware/core";
import { expect, userEvent, within } from "storybook/test";
import { questionMenuId } from "@/features/menus";
import { defaultMenuConfig, menuConfigAtom } from "@/features/menus/state/menu-config";
import { seed, withAtoms } from "@/story-support/atoms";
import { STORY_QUESTIONS, withSavedQuestions } from "@/story-support/saved-questions";
import type { ChatSelectionAttachment } from "../lib/chat-types";
import { composerDraftKey, EMPTY_COMPOSER_DRAFT } from "../lib/composer-draft";
import { composerDraftsAtom } from "../state/composer-drafts";
import { ChatComposer } from "./ChatComposer";

const TARGET: ConversationTarget = { kind: "book", id: "atomic-habits" };

const PASSAGE: ChatSelectionAttachment = {
  kind: "selection",
  text: "Every action you take is a vote for the type of person you wish to become.",
  cfiRange: "epubcfi(/6/8!/4/2/14,/1:0,/1:75)",
  chapterHref: "chapter-2.xhtml",
};

// Far longer than the one line it is given.
const LONG_PASSAGE: ChatSelectionAttachment = {
  kind: "selection",
  text: "It is a simple two-step process: decide the type of person you want to be, then prove it to yourself with small wins. Your habits are how you embody your identity — when you make your bed each day, you embody the identity of an organized person; when you write each day, you embody the identity of a creative person. The more you repeat a behavior, the more you reinforce the identity associated with that behavior.",
  cfiRange: "epubcfi(/6/8!/4/2/22,/1:0,/3:118)",
  chapterHref: "chapter-2.xhtml",
};

/** The book's conversation with `passage` already pending in its draft (`asked` once sent). */
function withPassage(passage: ChatSelectionAttachment, passageAsked = false) {
  return withAtoms(
    seed(composerDraftsAtom, new Map([[composerDraftKey(TARGET), { ...EMPTY_COMPOSER_DRAFT, passage, passageAsked }]])),
  );
}

/** The reader's arrangement of a book chat's composer, with `visible` beside the field. */
function arranged(visible: string[]) {
  return withAtoms(seed(menuConfigAtom, { ...defaultMenuConfig(), readerComposer: { visible, overflow: [] } }));
}

/** Where the field, its send button and the plate they are on stand. */
function placesOf(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const field = canvas.getByRole("textbox", { name: "Message" });
  return {
    field: field.getBoundingClientRect(),
    send: canvas.getByRole("button", { name: "Send" }).getBoundingClientRect(),
    // The plate is a surface without a role of its own.
    plate: field.closest(".bg-plate")!.getBoundingClientRect(),
  };
}

/**
 * The composer: one plate with what the message is about, the field, and what
 * can be added to it. The frame only supplies the panel width it normally sits
 * at the bottom of.
 *
 * The passage has no stories of its own: it never appears alone — it is either
 * pending in this composer (removable, one line) or read-only on a sent turn,
 * which is `ChatMessageItem`'s UserTurnWithAttachment.
 */
const meta = {
  title: "Interface/AI/ChatComposer",
  component: ChatComposer,
  decorators: [
    (Story) => (
      <div className="max-w-md bg-[var(--ra-main-surface-color)] pt-8">
        <Story />
      </div>
    ),
  ],
  args: {
    target: TARGET,
    isStreaming: false,
    onSend: () => {},
    onStop: () => {},
  },
} satisfies Meta<typeof ChatComposer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At rest: the send affordance stays disabled until there's text or a passage. */
export const Idle: Story = {};

/** Mid-reply: the send button swaps for the stop affordance. */
export const Streaming: Story = {
  args: { isStreaming: true },
};

/** A passage pulled in via "Talk this over": one line above the field, removable before sending. */
export const WithPendingAttachment: Story = {
  decorators: [withPassage(PASSAGE)],
};

/** A long passage keeps to its one line, so a greedy selection takes nothing from the page. */
export const WithLongAttachment: Story = {
  decorators: [withPassage(LONG_PASSAGE)],
};

/**
 * After asking about a passage: the passage stays so the next question follows up
 * on the same passage, and sending waits for words of its own.
 */
export const FollowingUpOnPassage: Story = {
  decorators: [withPassage(PASSAGE, true)],
};

/** Words that need a second line take the whole width, and the buttons go under them. */
export const LongerWords: Story = {
  decorators: [
    withAtoms(
      seed(
        composerDraftsAtom,
        new Map([
          [
            composerDraftKey(TARGET),
            {
              ...EMPTY_COMPOSER_DRAFT,
              passage: PASSAGE,
              text: "He says every action is a vote. What about the ones nobody chose, like the habits one grew up with?",
            },
          ],
        ]),
      ),
    ),
  ],
  play: async ({ canvasElement }) => {
    const { field, send } = placesOf(canvasElement);
    await expect(send.top).toBeGreaterThanOrEqual(field.bottom);
  },
};

/** With questions saved, what can be added is behind the "+": the image, the questions, and the way to change them. */
export const WithSavedQuestions: Story = {
  beforeEach: withSavedQuestions(STORY_QUESTIONS),
  decorators: [withAtoms(seed(menuConfigAtom, defaultMenuConfig()))],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Add" }));
    await expect(canvas.getByRole("button", { name: "Saved questions…" })).toBeVisible();
  },
};

/** The reader put the image and one question beside the field: one row still. */
export const ArrangedBesideTheField: Story = {
  beforeEach: withSavedQuestions(STORY_QUESTIONS),
  decorators: [arranged(["core:image", questionMenuId({ id: "quiz" })])],
  play: async ({ canvasElement }) => {
    const { field, send } = placesOf(canvasElement);
    await expect(send.top).toBeLessThan(field.bottom);
    await expect(send.left).toBeGreaterThanOrEqual(field.right);
  },
};

/** With more beside it than leaves room for words, the field has its own row whatever is written. */
export const TooManyBesideTheField: Story = {
  beforeEach: withSavedQuestions(STORY_QUESTIONS),
  decorators: [arranged(["core:image", ...STORY_QUESTIONS.map(questionMenuId)])],
  play: async ({ canvasElement }) => {
    const { field, send, plate } = placesOf(canvasElement);
    await expect(send.top).toBeGreaterThanOrEqual(field.bottom);
    await expect(field.width).toBeGreaterThan(plate.width * 0.9);
  },
};
