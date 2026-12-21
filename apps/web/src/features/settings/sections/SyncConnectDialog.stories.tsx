import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { idle, unauthenticated } from "@/features/sync/components/sync.fixtures";
import type { useSyncConnection } from "../hooks/useSyncConnection";
import { SyncConnectDialog } from "./SyncConnectDialog";

/** A stand-in connection: the dialog only calls these, never a live relay. */
function connection(patch: Partial<ReturnType<typeof useSyncConnection>> = {}): ReturnType<typeof useSyncConnection> {
  return {
    status: idle,
    profile: null,
    connected: false,
    busy: false,
    sendLink: async () => null,
    verifyToken: async () => {
      throw new Error("stories: verifyToken is not wired");
    },
    finishConnect: async () => ({ createdKeys: false }),
    disconnect: async () => {},
    requestSyncNow: async () => {},
    ...patch,
  } as unknown as ReturnType<typeof useSyncConnection>;
}

/**
 * The connect-account dialog: what sync does for a reader, a sign-in door,
 * the one-time token, the account it opened, then the encryption passphrase —
 * or, on an account that has one, the recovery key in its place. The device
 * that sets the passphrase ends on the recovery kit.
 *
 * Pulling the whole flow out of the settings page is what keeps Data & Sync a
 * list of quiet rows — and a stacked single-column dialog cannot overflow on a
 * narrow screen the way the old inline form did. Form state lives in the
 * dialog and deliberately survives the user leaving to fetch their token; it
 * resets only on a successful connect.
 */
const meta = {
  title: "Interface/Settings/SyncConnectDialog",
  component: SyncConnectDialog,
  parameters: { layout: "fullscreen" },
  args: { open: true, onClose: () => {}, sync: connection() },
} satisfies Meta<typeof SyncConnectDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The first step says what sync gives a reader, before asking for anything. */
export const Intro: Story = {};

/** Then a door — OAuth, or a magic link by email. */
export const SignInStep: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole("button", { name: /^Continue$/ }));
    // The dialog fades in as it opens; the step is visible once that settles.
    await waitFor(() => expect(body.getByRole("button", { name: /Google/ })).toBeVisible());
  },
};

/** An email typed, ready to request a link. */
export const EmailEntered: Story = {
  play: async (context) => {
    await SignInStep.play?.(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await userEvent.type(body.getAllByRole("textbox")[0], "reader@example.com");
  },
};

/** A request in flight: the controls disable until the relay answers. */
export const Busy: Story = {
  args: { sync: connection({ busy: true }) },
};

/** A transient verification failure keeps the token available to retry. */
export const VerificationRetry: Story = {
  args: {
    sync: connection({
      verifyToken: async () => {
        throw new Error("relay temporarily unavailable");
      },
    }),
  },
  play: async (context) => {
    await SignInStep.play?.(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole("button", { name: /Google/ }));
    const token = body.getByRole("textbox");
    await userEvent.type(token, "still-valid-token");
    await userEvent.click(body.getByRole("button", { name: /^Continue$/ }));
    await expect(body.getByRole("textbox")).toHaveValue("still-valid-token");
    await expect(body.getByText(/couldn't verify this token right now/i)).toBeVisible();
  },
};

type PlayContext = Parameters<NonNullable<Story["play"]>>[0];

/**
 * Signs in with a token and stops at the account it opened, shown as `email`
 * — the address the story's `verifyToken` answers with.
 */
async function confirmIdentity(context: PlayContext, email: string): Promise<void> {
  await SignInStep.play?.(context);
  const body = within(context.canvasElement.ownerDocument.body);
  await userEvent.click(body.getByRole("button", { name: /Google/ }));
  await userEvent.type(body.getByRole("textbox"), "story-sign-in-token");
  // Exact match: the OAuth buttons also start with "Continue".
  await userEvent.click(body.getByRole("button", { name: /^Continue$/ }));
  await expect(body.getByText(email)).toBeVisible();
  // Identity confirmation is a separate action: no password control exists
  // until the user explicitly continues from the displayed account.
  await expect(body.queryByLabelText("Encryption passphrase")).not.toBeInTheDocument();
}

/** The identity gate: the account a token opened, in full, BEFORE the
 *  passphrase field appears — the login-CSRF defense in its visible form. */
export const ConfirmedIdentity: Story = {
  args: {
    sync: connection({
      verifyToken: async () => ({
        session: "sess_story",
        accountId: "acct_story",
        email: "attacker@example.com",
        keys: null,
      }),
    }),
  },
  play: (context) => confirmIdentity(context, "attacker@example.com"),
};

/** The encryption secret appears only after the visible identity gate. On a
 *  new account it is chosen here, and there is no recovery key yet to use. */
export const PassphraseStep: Story = {
  args: ConfirmedIdentity.args,
  play: async (context) => {
    await ConfirmedIdentity.play?.(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole("button", { name: /^Continue$/ }));
    await expect(body.getByLabelText("Encryption passphrase")).toBeVisible();
    await expect(body.queryByRole("button", { name: "Use recovery key instead" })).not.toBeInTheDocument();
  },
};

const existingAccount = connection({
  verifyToken: async () => ({
    session: "sess_story",
    accountId: "acct_story",
    email: "reader@example.com",
    keys: { kdfSalt: "c2FsdA==", kdfParams: { algo: "argon2id", t: 2, m: 19_456, p: 1 }, keyCheck: "v1:story" },
  }),
});

/** Joining an account that has a passphrase: the recovery key can stand in for it. */
export const ExistingAccountPassphrase: Story = {
  args: { sync: existingAccount },
  play: async (context) => {
    await confirmIdentity(context, "reader@example.com");
    const body = within(context.canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole("button", { name: /^Continue$/ }));
    await expect(body.getByLabelText("Encryption passphrase")).toBeVisible();
    await expect(body.getByRole("button", { name: "Use recovery key instead" })).toBeVisible();
  },
};

/** The recovery key in place of the passphrase; a typo is caught before anything is sent. */
export const RecoveryKeyTypo: Story = {
  args: { sync: existingAccount },
  play: async (context) => {
    await ExistingAccountPassphrase.play?.(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole("button", { name: "Use recovery key instead" }));
    await expect(body.queryByLabelText("Encryption passphrase")).not.toBeInTheDocument();
    await userEvent.type(
      body.getByLabelText("Recovery key"),
      "1H8ZQ-4M2KD-T7XWB-9C3NF-R6V0J-YP5SE-2GA1K-8DMXT-QW4BN-6HZR3-C9F27",
    );
    await userEvent.click(body.getByRole("button", { name: "Connect" }));
    await expect(body.getByText(/typo in this recovery key/)).toBeVisible();
  },
};

/** The device that chose the passphrase ends on the recovery kit. */
export const RecoveryKitStep: Story = {
  args: {
    sync: connection({
      verifyToken: ConfirmedIdentity.args!.sync!.verifyToken,
      finishConnect: async () => ({ createdKeys: true }),
    }),
  },
  play: async (context) => {
    await PassphraseStep.play?.(context);
    const body = within(context.canvasElement.ownerDocument.body);
    await userEvent.type(body.getByLabelText("Encryption passphrase"), "correct horse battery staple");
    await userEvent.click(body.getByRole("button", { name: "Connect" }));
    await expect(body.getByRole("heading", { name: "Save your recovery kit" })).toBeVisible();
    await expect(body.getByRole("button", { name: "Save recovery kit…" })).toBeVisible();
    await expect(body.getByRole("button", { name: "Later" })).toBeVisible();
  },
};

/**
 * Reached from a rejected session, where this same dialog is a re-login rather
 * than a first sign-in.
 */
export const Relogin: Story = {
  args: {
    sync: connection({
      status: unauthenticated,
      connected: true,
      profile: {
        syncEnabled: true,
        remoteAccountId: "acct_9f4c2b7ae1d0",
        encryptionKeyRef: "key_local",
        lastPushAt: null,
        lastPullAt: null,
      },
    }),
  },
};

/** Closed — the dialog renders nothing. */
export const Closed: Story = {
  args: { open: false },
};
