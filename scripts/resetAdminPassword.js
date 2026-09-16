/**
 * Reset an admin's password directly against the database.
 *
 * For when you are locked out of the admin panel and cannot use a reset link.
 * Requires shell access to this machine and the MONGODB_URI in .env, so it is
 * only usable by someone who already controls the deployment.
 *
 *   node scripts/resetAdminPassword.js --list
 *   node scripts/resetAdminPassword.js --email=you@example.com
 *   node scripts/resetAdminPassword.js --email=you@example.com --password='NewPass123'
 *   node scripts/resetAdminPassword.js --email=you@example.com --promote
 *
 * With no --password, a strong one is generated and printed once. The password
 * is hashed with the same bcrypt cost the app uses, so nothing else changes
 * about the account.
 */

import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import dotenv from "dotenv";
import crypto from "crypto";
import path from "path";
import readline from "readline";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const args = process.argv.slice(2);
const argOf = (name) =>
    args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const argEmail = argOf("email");
const argPassword = argOf("password");
const wantList = args.includes("--list");
const wantPromote = args.includes("--promote");
const skipPrompt = args.includes("--yes");

const rawURI = process.env.MONGODB_URI || "";
const siteName = (process.env.NEXT_PUBLIC_SITE_NAME || "arclay").toLowerCase();
let MONGODB_URI = rawURI;
if (rawURI && !rawURI.includes(".net/")) {
    MONGODB_URI = rawURI.replace(".net", `.net/${siteName}`);
}

// Minimal schema: this script only ever touches password and role, and using a
// loose schema keeps it working even if the app's model gains fields.
const User = mongoose.models.User || mongoose.model(
    "User",
    new mongoose.Schema({}, { strict: false, collection: "users" })
);

/** Readable but strong: no ambiguous characters to misread off a terminal. */
function generatePassword(length = 16) {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const bytes = crypto.randomBytes(length);
    return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

function confirm(question) {
    if (skipPrompt) return Promise.resolve(true);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => {
        rl.question(`${question} (y/N) `, (answer) => {
            rl.close();
            resolve(/^y(es)?$/i.test(answer.trim()));
        });
    });
}

async function main() {
    if (!MONGODB_URI) {
        console.error("MONGODB_URI is not set in .env");
        process.exit(1);
    }

    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
    console.log(`Connected to ${mongoose.connection.name}\n`);

    if (wantList || !argEmail) {
        const admins = await User.find({ role: "admin" }, { email: 1, name: 1, isActive: 1 })
            .sort({ createdAt: 1 })
            .lean();

        if (admins.length === 0) {
            console.log("No admin accounts exist.");
            console.log("Run again with --email=<your account> --promote to make one an admin.");
        } else {
            console.log(`Admin accounts (${admins.length}):`);
            for (const a of admins) {
                console.log(`  ${a.email}${a.name ? `  (${a.name})` : ""}${a.isActive === false ? "  [INACTIVE]" : ""}`);
            }
        }

        if (!argEmail) {
            console.log("\nTo reset one:");
            console.log("  node scripts/resetAdminPassword.js --email=<email>");
            await mongoose.disconnect();
            return;
        }
        console.log("");
    }

    const email = argEmail.trim().toLowerCase();
    const user = await User.findOne({ email });

    if (!user) {
        console.error(`No account found for ${email}`);
        console.error("Run with --list to see the admin accounts that do exist.");
        process.exit(1);
    }

    if (user.role !== "admin" && !wantPromote) {
        console.error(`${email} exists but is a "${user.role}", not an admin.`);
        console.error("Re-run with --promote to also grant admin access.");
        process.exit(1);
    }

    if (argPassword && argPassword.length < 6) {
        console.error("Password must be at least 6 characters (the app enforces this too).");
        process.exit(1);
    }

    const password = argPassword || generatePassword();
    const generated = !argPassword;

    const ok = await confirm(
        `Reset the password for ${email}${wantPromote && user.role !== "admin" ? " and promote to admin" : ""}?`
    );
    if (!ok) {
        console.log("Cancelled — nothing changed.");
        await mongoose.disconnect();
        return;
    }

    // Same cost factor as UserSchema.pre('save'), so the app's login comparison
    // works against this hash unchanged.
    const salt = await bcrypt.genSalt(10);
    const hash = await bcrypt.hash(password, salt);

    const update = { password: hash, isActive: true };
    if (wantPromote) update.role = "admin";

    await User.updateOne({ _id: user._id }, { $set: update });

    console.log(`\n✓ Password reset for ${email}`);
    if (wantPromote && user.role !== "admin") console.log("✓ Promoted to admin");
    if (generated) {
        console.log(`\n  New password:  ${password}`);
        console.log("\n  Shown once — copy it now, then sign in and change it.");
    } else {
        console.log("\n  Sign in with the password you supplied.");
        console.log("  Note: it is in your shell history — clear it if that matters.");
    }

    await mongoose.disconnect();
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
