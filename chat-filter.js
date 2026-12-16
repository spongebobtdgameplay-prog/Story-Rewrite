"use strict";

(function installStoryRewriteChatFilter(root, factory) {
    const Filter = factory();

    if (typeof module === "object" && module && module.exports) {
        module.exports = Filter;
    }

    if (root) {
        root.StoryRewriteChatFilter = Filter;
    }
})(typeof globalThis === "object" ? globalThis : null, function createStoryRewriteChatFilter() {
    const BlockedTerms = [
        "motherfucker", "motherfuckers", "motherfucking", "motherfuck",
        "fuckface", "fuckhead", "fuckwit", "fucktard", "fuckboy", "fuckboys",
        "fucked", "fucker", "fuckers", "fucking", "fuck", "bullshit",
        "horseshit", "shithead", "shitbag", "shitface", "shitshow", "shitstain",
        "shitty", "shitter", "shitless", "shits", "shit",
        "bitchfoool", "bitchfool", "bitchless", "bitchlees", "bitchl",
        "bitches", "bitchy", "bitch", "asshole", "arsehole", "asswipe",
        "asshat", "assclown", "jackass", "dumbass", "smartass", "dickhead",
        "dickweed", "dickface", "dick", "cocksucker", "cockhead", "cock",
        "pussy", "pussies", "twat", "wanker", "prick", "cunt", "slut",
        "whore", "whorish", "whorehouse", "hoe", "skank", "thot", "hussy",
        "bastard", "bollocks", "bugger", "goddamn", "dammit", "pisshead",
        "pissed", "piss", "douchebag", "douche", "dipshit", "crap", "crappy",
        "fartface", "jerkoff", "scumbag", "shitbird", "shitfuck",
        "nigger", "niggers", "nigga", "niggas", "chink", "chinks", "gook",
        "gooks", "spic", "spics", "wetback", "wetbacks", "beaner", "beaners",
        "kike", "kikes", "coon", "coons", "raghead", "towelhead", "paki",
        "pakis", "faggot", "faggots", "fag", "fags", "dyke", "dykes",
        "tranny", "trannies", "shemale", "retard", "retarded", "spaz",
        "spastic", "cripple", "crippled", "mongoloid", "redskin",
        "idiot", "moron", "imbecile", "dumbfuck", "loser"
    ];

    const PrefixTerms = new Set([
        "bitch", "whore", "fuck", "shit", "cunt", "slut", "fag", "faggot",
        "nigger", "nigga", "asshole", "wanker", "twat", "pussy", "skank",
        "spic", "chink", "kike", "wetback", "beaner", "gook", "coon",
        "tranny", "dyke"
    ]);

    const CharacterMap = Object.freeze({
        "а": "a", "А": "a", "ɑ": "a", "α": "a",
        "Ь": "b", "ь": "b", "в": "b", "β": "b",
        "с": "c", "С": "c", "ϲ": "c",
        "ԁ": "d", "ժ": "d",
        "е": "e", "Е": "e", "ε": "e",
        "і": "i", "І": "i", "ι": "i", "ӏ": "i",
        "ј": "j", "Ј": "j",
        "к": "k", "К": "k", "κ": "k",
        "м": "m", "М": "m", "μ": "m",
        "ո": "n", "п": "n",
        "о": "o", "О": "o", "ο": "o",
        "р": "p", "Р": "p", "ρ": "p",
        "ѕ": "s", "Ѕ": "s",
        "т": "t", "Т": "t", "τ": "t",
        "у": "y", "У": "y", "υ": "y",
        "х": "x", "Х": "x", "χ": "x"
    });

    const NamedEntities = Object.freeze({
        amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " "
    });

    function DecodeCodePoint(Match, Digits, Radix) {
        const Code = Number.parseInt(Digits, Radix);
        if (!Number.isInteger(Code) || Code <= 0 || Code > 0x10FFFF) return Match;
        try {
            return String.fromCodePoint(Code);
        } catch {
            return Match;
        }
    }

    function DecodeObfuscation(Value) {
        let Text = String(Value ?? "");

        for (let Pass = 0; Pass < 4; Pass += 1) {
            const Previous = Text;

            Text = Text
                .replace(/&#x([0-9a-f]{1,6});?/gi, (Match, Digits) => DecodeCodePoint(Match, Digits, 16))
                .replace(/&#([0-9]{1,7});?/g, (Match, Digits) => DecodeCodePoint(Match, Digits, 10))
                .replace(/&([a-z]+);/gi, (Match, Name) => NamedEntities[Name.toLowerCase()] || Match)
                .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (Match, Digits) => DecodeCodePoint(Match, Digits, 16))
                .replace(/\\u([0-9a-f]{4})/gi, (Match, Digits) => DecodeCodePoint(Match, Digits, 16))
                .replace(/\\x([0-9a-f]{2})/gi, (Match, Digits) => DecodeCodePoint(Match, Digits, 16));

            if (/%[0-9a-f]{2}/i.test(Text)) {
                try {
                    Text = decodeURIComponent(Text);
                } catch {
                    Text = Text.replace(/%([0-9a-f]{2})/gi, (Match, Digits) =>
                        DecodeCodePoint(Match, Digits, 16)
                    );
                }
            }

            if (Text === Previous) break;
        }

        return Text;
    }

    function NormalizeForModeration(Value) {
        return DecodeObfuscation(Value)
            .replace(/\r\n?/g, "\n")
            .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
            .replace(/\p{Cf}/gu, "")
            .normalize("NFKC")
            .trim();
    }

    function Canonicalize(Value) {
        let Text = NormalizeForModeration(Value)
            .normalize("NFKD")
            .replace(/\p{M}+/gu, "")
            .replace(/[аАɑαЬьвβсСϲԁժеЕεіІιӏјЈкКκмМμոոОοрРρѕЅтТτуУυхХχ]/gu, Character =>
                CharacterMap[Character] || Character
            )
            .toLowerCase();

        Text = Text
            .replace(/[014357@!$]/g, Character => ({
                "0": "o", "1": "i", "4": "a", "3": "e",
                "5": "s", "7": "t", "@": "a", "!": "i", "$": "s"
            })[Character] || Character)
            .replace(/([a-z0-9])\1{2,}/g, "$1");

        return Text;
    }

    const Separators = "[\\s\\p{P}\\p{S}\\p{Cf}]*";
    const Matchers = [...new Set(BlockedTerms)]
        .sort((A, B) => B.length - A.length)
        .map(Term => {
            const SpelledTerm = [...Term].join(Separators);
            const OptionalSuffix = PrefixTerms.has(Term) ? "(?:[a-z0-9]{1,24})?" : "";
            return {
                term: Term,
                expression: new RegExp(
                    "(^|[^a-z0-9])(" + SpelledTerm + ")" +
                    OptionalSuffix + "(?=$|[^a-z0-9])",
                    "giu"
                )
            };
        });

    function FindBlockedTerms(Value) {
        const Text = Canonicalize(Value);
        const Matches = [];

        for (const Entry of Matchers) {
            Entry.expression.lastIndex = 0;
            if (Entry.expression.test(Text)) Matches.push(Entry.term);
        }

        return [...new Set(Matches)];
    }

    function Mask(Value) {
        const Text = NormalizeForModeration(Value);
        if (!Text) return Text;
        if (!FindBlockedTerms(Text).length) return Text;

        let Masked = Text;
        for (const Entry of Matchers) {
            const Expression = new RegExp(Entry.expression.source, Entry.expression.flags);
            Masked = Masked.replace(Expression, (FullMatch, Prefix) =>
                Prefix + "*".repeat([...FullMatch.slice(Prefix.length)].length)
            );
        }

        return Masked === Text ? "****" : Masked;
    }

    return Object.freeze({
        terms: Object.freeze([...new Set(BlockedTerms)]),
        normalizeForModeration: NormalizeForModeration,
        findBlockedTerms: FindBlockedTerms,
        isBlocked: Value => FindBlockedTerms(Value).length > 0,
        mask: Mask
    });
});
