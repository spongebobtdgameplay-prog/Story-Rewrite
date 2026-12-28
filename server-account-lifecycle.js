"use strict";

async function softDeleteAccount(Database, Account, EnsureTrustPassSchema, NormalizeUsernameKey) {
    if (!Database || typeof Database.connect !== "function") {
        throw new Error("The account database is unavailable.");
    }
    if (typeof EnsureTrustPassSchema !== "function" || typeof NormalizeUsernameKey !== "function") {
        throw new Error("Account deletion dependencies are unavailable.");
    }

    const UsernameKey = String(
        Account?.usernameKey || NormalizeUsernameKey(Account?.username || "")
    ).trim();
    if (!UsernameKey) throw new Error("A valid account is required.");

    // Make sure the trust-pass table exists before opening the deletion transaction.
    await EnsureTrustPassSchema();

    const Client = await Database.connect();
    let TransactionOpen = false;

    try {
        await Client.query("BEGIN");
        TransactionOpen = true;

        const Deleted = await Client.query(
            "UPDATE accounts " +
            "SET deleted_at = COALESCE(deleted_at, NOW()), updated_at = NOW() " +
            "WHERE username_key = $1 AND deleted_at IS NULL " +
            "RETURNING account_id",
            [UsernameKey]
        );

        if (!Number(Deleted.rowCount || 0)) {
            await Client.query("ROLLBACK");
            TransactionOpen = false;
            return { rowCount: 0 };
        }
        await Client.query(
            "DELETE FROM story_rewrite_sessions WHERE username_key = $1",
            [UsernameKey]
        );


        const AccountId = String(Deleted.rows?.[0]?.account_id || Account.accountId || "").trim();
        if (!AccountId) throw new Error("The account ID is unavailable for session revocation.");

        await Client.query(
            "UPDATE story_rewrite_auth_sessions " +
            "SET revoked_at = COALESCE(revoked_at, NOW()) " +
            "WHERE account_id = $1 AND revoked_at IS NULL",
            [AccountId]
        );

        await Client.query(
            "UPDATE story_rewrite_trust_passes " +
            "SET revoked_at = COALESCE(revoked_at, NOW()) " +
            "WHERE username_key = $1 AND revoked_at IS NULL",
            [UsernameKey]
        );

        await Client.query("COMMIT");
        TransactionOpen = false;
        return { rowCount: Number(Deleted.rowCount || 1) };
    } catch (Error) {
        if (TransactionOpen) {
            try {
                await Client.query("ROLLBACK");
            } catch {}
        }
        throw Error;
    } finally {
        Client.release();
    }
}

module.exports = Object.freeze({ softDeleteAccount });
