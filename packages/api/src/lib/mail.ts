import { randomUUID } from "node:crypto";
import { GoogleAuth } from "google-auth-library";

export type Mail = { to: string[]; replyTo?: string; subject: string; text: string };
export interface Mailer {
  readonly sender: string;
  send(mail: Mail): Promise<void>;
}

const SCOPE = "https://www.googleapis.com/auth/gmail.send";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const TIMEOUT_MS = 8_000;

// What went wrong, in words fit for the Settings page and the queue. The
// response itself goes to the log, not the screen.
export class MailError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}

// Mail goes out through Gmail, from an address in NMBM's own Workspace:
// a report can name a client, and Workspace is already under NMBM's
// signed BAA, where a mail vendor would need one of its own.
//
// There's no password or key file. The Cloud Run account signs a request
// through the IAM API saying "send as this address", and Google honors it
// because a Workspace super admin allowed this account that one scope
// (docs/DEPLOY.md, "Feedback emails").
export class GmailMailer implements Mailer {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    readonly sender: string,
    private readonly identity: () => Promise<{ email: string; accessToken: string }> = cloudRunIdentity,
    private readonly request: typeof fetch = fetch,
  ) {}

  async send(mail: Mail) {
    // One limit for the whole exchange: whoever pressed Send is waiting.
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const token = await this.accessToken(signal);
      const res = await this.request("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ raw: Buffer.from(mimeMessage(this.sender, mail)).toString("base64url") }),
        signal,
      });
      if (!res.ok) {
        throw new MailError(`Gmail refused the message (${res.status}).`, await res.text());
      }
    } catch (e) {
      if (e instanceof MailError) throw e;
      if (signal.aborted) throw new MailError("Google didn't answer in time.");
      throw new MailError("Google couldn't be reached.", e instanceof Error ? e.message : String(e));
    }
  }

  private async accessToken(signal: AbortSignal) {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const me = await this.identity();
    const now = Math.floor(Date.now() / 1000);
    const signed = await this.request(
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(me.email)}:signJwt`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${me.accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          payload: JSON.stringify({ iss: me.email, sub: this.sender, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }),
        }),
        signal,
      },
    );
    if (!signed.ok) {
      throw new MailError("The app's Google Cloud account can't sign its request to Gmail.", await signed.text());
    }
    const { signedJwt } = (await signed.json()) as { signedJwt: string };
    const res = await this.request(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedJwt }),
      signal,
    });
    if (!res.ok) {
      throw new MailError(
        `Google hasn't allowed this app to send as ${this.sender} yet. A Workspace super admin allows it under domain-wide delegation, and it can take up to a day to start working.`,
        await res.text(),
      );
    }
    const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: access_token, expiresAt: Date.now() + expires_in * 1000 };
    return access_token;
  }
}

async function cloudRunIdentity() {
  const auth = new GoogleAuth({ scopes: "https://www.googleapis.com/auth/cloud-platform" });
  const [credentials, accessToken] = await Promise.all([auth.getCredentials(), auth.getAccessToken()]);
  if (!credentials.client_email || !accessToken) throw new Error("no Google Cloud service account to send from");
  return { email: credentials.client_email, accessToken };
}

// Plain text on purpose: what somebody typed into the form is never
// markup in somebody else's inbox. Everything typed is base64 in the
// message, the subject included, so a line break in it can't start a
// header of its own.
export function mimeMessage(sender: string, mail: Mail) {
  const encoded = (text: string) => {
    // An encoded word holds at most 75 characters, so a long subject is
    // several, split between characters and never inside one.
    const words: string[] = [];
    let chunk = "";
    for (const char of text.replace(/\s+/g, " ")) {
      if (Buffer.byteLength(chunk + char) > 42) {
        words.push(chunk);
        chunk = "";
      }
      chunk += char;
    }
    words.push(chunk);
    return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join("\r\n ");
  };
  const body = Buffer.from(mail.text).toString("base64").replace(/.{76}/g, "$&\r\n");
  return [
    `From: ${encoded("NMBM Case Management")} <${sender}>`,
    `To: ${mail.to.join(", ")}`,
    ...(mail.replyTo ? [`Reply-To: ${mail.replyTo}`] : []),
    `Subject: ${encoded(mail.subject)}`,
    `Message-ID: <${randomUUID()}@${sender.split("@")[1]}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ].join("\r\n");
}

// Null until MAIL_SENDER names the address to send from: everything that
// mails says so and carries on without it.
export function createMailer(): Mailer | null {
  const sender = process.env.MAIL_SENDER?.trim().toLowerCase();
  return sender ? new GmailMailer(sender) : null;
}
