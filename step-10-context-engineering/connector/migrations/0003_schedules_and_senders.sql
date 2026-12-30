-- What starts work with nobody there: each company's morning, and who may send it webhooks.
--
-- Both live in D1 because they are needed BEFORE a company is known: the timer asks "whose morning has
-- come?" across all companies, and a webhook only says who sends it. The timer runs every 15 minutes, so
-- this also lets Neon sleep: it is opened only for a company that is due.

-- The company's own clock. A company without a row in "tenant" has the default too (src/schedule.ts).
ALTER TABLE "tenant" ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'Asia/Karachi';

-- One row per company: the one clerk whose permission its automatic runs use (the design call in
-- ../../NOTES.md). No row: nobody turned it on.
CREATE TABLE "triage_schedule" (
  "organizationId" TEXT NOT NULL PRIMARY KEY REFERENCES "organization" ("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  -- needs_sign_in: the permission was refused or has ended. Nothing starts until a person turns it on again.
  "state" TEXT NOT NULL CHECK ("state" IN ('on', 'needs_sign_in')),
  "reason" TEXT,
  "localTime" TEXT NOT NULL DEFAULT '07:00' CHECK ("localTime" GLOB '[0-2][0-9]:[0-5][0-9]'),
  -- When the clerk's permission ends, 7 days after they gave it.
  "until" TEXT NOT NULL,
  -- The last day, in the company's own time, whose triage is on the queue.
  "lastDay" TEXT
);

-- Who may send webhooks, and for which one company. The key that checks a sender's signature is worked out
-- in the portal from its own secret, so nothing here is secret.
CREATE TABLE "webhook_sender" (
  "id" TEXT NOT NULL PRIMARY KEY CHECK ("id" GLOB 'snd_[a-z0-9]*'),
  "organizationId" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "disabled" INTEGER NOT NULL DEFAULT 0
);
