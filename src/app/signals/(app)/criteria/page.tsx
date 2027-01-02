import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";

/**
 * What makes a ping, in one place. Hand-kept: when a rule changes in the Polymarket-Tools repo (alerts/rules.py,
 * alerts/watch.py, alerts/grade.py), update docs/PING-RULES.md there and this page.
 */
type Row = [rule: string, setting?: string];

const SECTIONS: { index: string; title: string; note?: string; rows: Row[] }[] = [
  {
    index: "01 / Who",
    title: "Wallets",
    rows: [
      ["Only the tracked wallets ping (see Wallets). Nothing pings for anyone else.", "data/watchlist.json"],
      ["One exception, \"Our own find\": a bet whose rules pay something people don't expect, or a price our own model says is wrong. No wallet is behind it, so auto-buy leaves it alone and only an Approve buys it. These can be sports and can cost 10¢ or less.", "own.py · data/own/; prices.ts · isOwn()"],
      ["Each wallet's trades are read straight off the Polygon blockchain (checked every 0.5 s), ~4–7 s before Polymarket lists them. Polymarket's own list is still checked every second as the backup (at most 10 wallet reads a second); a trade counts once, whichever sees it first.", "chain.py · watch.py poll_seconds = 1"],
      ["Two watchers run: Tony's Mac and Ando's PC. A ping reaches phones once, from whichever sees the trade first.", "site.py · source_id; ingest · dedupe"],
    ],
  },
  {
    index: "02 / When",
    title: "A ping fires",
    rows: [
      ["A wallet's buys of the same outcome within 30 minutes are added up as one buy.", "rules.py · add_up_minutes = 30"],
      ["It pings when that total reaches $250 for prices between 10¢ and 50¢ …", "rules.py · min_usd_cheap = 250, cheap_lo = 0.10, cheap_hi = 0.50"],
      ["… or $500 at any other price, and again each time another full line is added. (Halved 14 Dec: see Changes.)", "rules.py · min_usd = 500"],
      ["A sell of $1,000 or more shows on the site as an Exit, only if we pinged that wallet's buy of the same outcome. Owners don't get it on Telegram: the next rule covers the bets we hold.", "rules.py · sells = True, min_usd_sell = 1000; watch.py · handle()"],
      ["When a wallet we copied gets out of a bet the account still holds, the owners get a Telegram message: once at half gone, once at nearly all. Small sales add up, and buying the other side counts. Nothing is sold.", "exits.ts · checkExits()"],
      ["While auto-buy is on, owners get a Telegram message when the account has cash for only one more full buy, and again when it has none. It lists any bets at 97¢ or more that are holding money.", "cash.ts · checkCash()"],
      ["Owners get a Telegram message when Polymarket warns it may rule on a bet the account holds, when it rules, and when the result is disputed. A ping on a market with a ruling pending says so. A note somebody else posted is never called a ruling. Nothing is bought or sold because of it.", "rulings.ts · checkRulings(), pendingNote()"],
      ["\"N wallets agree\": 2+ tracked wallets buy the same outcome within 24 hours, each with $250 or more.", "rules.py · cluster_wallets = 2, cluster_hours = 24, cluster_min_usd = 250"],
    ],
  },
  {
    index: "03 / Approve",
    title: "Which pings you can act on",
    note: "Held pings show on the board but have no Approve button and don't buzz phones.",
    rows: [
      ["Only a wallet's first buy ping in each market (outcome) can be approved.", "watch.py · held()"],
      ["Waiting shows only pings that pass every check when you look: first buy, over 10¢, ends within 30 days, still trading (past its listed end date or in review is fine), above 1¢ and under 99¢ now, within 5¢ of the ping, under 15 minutes old (Results lose money past that), and the wallet still holds. A Telegram Approve not bought within 15 minutes (the Mac was off) is dropped. The rest move to Missed with the reason (Finished once the market is resolved), and tapping Approve on Telegram refuses them (\"Not bought: …\") instead of buying. In a trade's first 5 minutes an auto-buy or a Telegram Approve skips the 5¢ check: Polymarket's price can still be from before the trade, and the buyer's own limit decides.", "prices.ts · notNow()"],
      ["Telegram shows Approve only on a buy that passes those checks when it arrives; others say why not. After 15 minutes an untapped message turns to \"Expired\". With Auto-buy on (Settings, owners), a passing buy is bought on arrival without a tap, up to the daily cap. Auto-buy leaves three kinds for you to approve: 90¢ or more, the \"Tap to buy\" wallets (Car, eightpenguins and The Spirit of Ukraine>UMA), and an outcome it has already bought three times.", "autobuy.ts · onNewPing(), sweep()"],
      ["Held: Adding to position, the same wallet buying more of an outcome it already pinged.", "watch.py · held()"],
      ["Held: Longshot, a buy at 10¢ or less.", "rules.py · longshot = 0.10"],
      ["\"N wallets agree\" pings buzz phones but can't be approved: same bet as the earlier pings.", "watch.py · CLUSTER_HOLD"],
      ["Held: Crypto or sports market (Polymarket's crypto, sports or esports tags, on the event or the market itself, or a market it marks as a game). Checked again here before a buy.", "rules.py · skip_tags = ('crypto', 'sports', 'esports')"],
      ["Held: Market ends more than 30 days after the trade. No end date: kept.", "rules.py · max_days_to_end = 30"],
    ],
  },
  {
    index: "04 / Verdict",
    title: "Looks good, Mixed, Looks bad",
    note: "Points add up: +2 or more is Looks good, −2 or less Looks bad, anything between Mixed. A sell is an Exit. The verdict only labels a ping; it never stops one.",
    rows: [
      ["Wallet's record (z-score on finished bets): z ≥ 2 +2, z ≥ 1 +1, z ≤ −0.5 −1", "grade.py"],
      ["Price: 93¢ or more −2 (little upside); 10¢ or less −1 (longshot)", "grade.py"],
      ["Size for them: 5%+ of their bankroll +1; under 0.5% −1", "grade.py"],
      ["Price since they bought: up 5¢+ −1; down 5¢+ +1", "grade.py"],
      ["2+ tracked wallets on the same outcome within 24 hours +2", "grade.py"],
      ["$1,000 can't be bought within 5¢ of the market price −1", "grade.py"],
      ["Good / bad thresholds", "grade.py · GOOD = 2, BAD = −2"],
    ],
  },
  {
    index: "05 / After",
    title: "Approving",
    rows: [
      ["Approve or Skip on Telegram or here. Each person decides only for themselves.", ""],
      ["An owner's Approve on Telegram buys on the shared account, at most 5¢ over the last price the wallet paid (3¢ over the ping when the wallet waited with a bid; up to 10¢ over the ping for mrworldwide, up to 90¢). Approve here opens the filled-in order in your browser, and anyone else's Telegram Approve has their own helper open the market: those place nothing by themselves.", "pings.ts · decide()"],
      ["Every bet costs the same: $35, whichever wallet and price. Once the account (cash + open bets) is worth under about $855 it shrinks: a 17th of what the account has over $300, in $5 steps, never under $5.", "prices.ts · stakeFor(), TOP_STAKE; autobuy.py · MAX_STAKE"],
    ],
  },
  {
    index: "06 / Changes",
    title: "Why the rules changed",
    note: "Backtests replay the tracked wallets' real trades: $1,000 per approvable ping, bought 1 minute late at +1¢, Polymarket's taker fees included, held to the end. Two periods: the last 60 days and 14 Jun – 13 Oct. A change ships only if it wins in both.",
    rows: [
      ["2 Jan · Every bet is $35 at most again (was $75), and shrinks once the account is worth under about $855: $10 at $470. The account fell from $957 to $468 in two days, mostly on six bets on one ceasefire. The bets we could have copied since 24 November lost 9% per $1 on average, and the best estimate for copying is now about +2 to +3% per $1, not +4.5%. In simulated years from $468 the typical one ends at $461 at this size against $321 at the bigger one, and the account falls under $200 in 20% of them instead of 43%. The average year ends lower, $895 against $1,210, because a few very good years pull it up. A limit per event was tested too: it changed almost nothing.", "prices.ts · stakeFor(), TOP_STAKE"],
      ["31 Dec · The 5¢ limit counts from the last price a wallet paid, not from its average (Ando). A big purchase runs up through several sellers. daydayup27's Iran ceasefire No cost 43¢ on average but 48¢ for its last shares, so our 48¢ limit missed the next seller by 1¢, and it was at 88¢ ten minutes later. The limit would have been 53¢. It moves up at most 10¢ this way, and the extra stops at 90¢. Of 1,271 past bets refused on price, the 467 this adds made 4.0% per $1 and the rest lost 2.7%. About 60 to 70% likely to be a real gain and not luck. A wider limit for every bet, or trying again for 3 minutes, didn't pay.", "autobuy.py · limit()"],
      ["28 Dec · mrworldwide's bets are bought up to 10¢ over the ping, not 5¢, as long as that stays within 90¢ (Ando). The bot skipped their Miyazaki election bet at 81¢ because its limit was 78¢, and it won. Of their finished bets from June to December, the 18 that had jumped 5 to 10¢ within a minute won 16 times (+21% per $1), about 75% likely to be a real gain and not luck: everyone else's such bets made about +1%. Past 10¢ the average wallet's copies lose, so the limit isn't gone altogether. Other wallets keep 5¢: over 700 past bets that had jumped further only broke even.", "autobuy.py · limit()"],
      ["28 Dec · Every bet is $75 now (was $35 at most, about $30 at today's account), and shrinks once the account is worth under about $735. Ando's call. Both the wins and the losses are about two and a half times as big. In simulated years from $794, at about a buy a day, the average year ends at $1,535 instead of $1,249, but a typical one at $887 instead of $1,054, and the account falls under $300 in 39% of them instead of 3%. Up to three wallets can still be copied on one outcome, so that is $225 at most.", "prices.ts · stakeFor(), TOP_STAKE; autobuy.py · MAX_STAKE"],
      ["24 Dec · The Spirit of Ukraine>UMA is followed, approve-only (Ando asked for it): its pings show and Approve buys, auto-buy skips it. It is up $2.3M since 2021, but mostly by buying near-certain bets at 95¢ and up with about $1.8M. Of its pings in the last 14 days none could have been copied, and the 59 finished bets we could have copied since Nov 2024 lost 14.3% per $1. The Wallets page now shows the approve-only wallets as a group of their own.", "prices.ts · NO_AUTO_BUY"],
      ["24 Dec · Pings can now also be finds of our own (\"Our own find\"), not only wallets' buys: research scripts on Ando's PC hand them to the watcher. They always wait for an Approve, and only a rule that has been checked may send one. No rule for wallet pings changed.", "own.py · prices.ts isOwn()"],
      ["23 Dec (night) · Warnings, rulings and disputes now reach owners for markets made since December too. Polymarket puts every new market on a newer contract, which the site didn't read: that was 123 of the 132 December markets we pinged. And a note posted by anyone but Polymarket is no longer shown as a ruling: on the older contracts anyone can write one, and on 21 and 22 December a stranger did. No buying rule changed.", "rulings.ts · checkRulings()"],
      ["23 Dec (evening) · Auto-buy buys one outcome up to three times, whichever wallets it copies (was two hand-checked wallets, and a trial wallet only when nothing held it). That split was made for bets of $75 and $25. Every bet is $35 now, so three are $105, less than the $150 allowed before. A second and third wallet on an outcome did at least as well as the first: +7.0% against +3.5% per $1 for outside wallets with a good record, Mar 2024 to Dec 2026. About 80% likely to beat the old rule and worth roughly $10 per 60 days, with up to 6% more swing. The price of it: when several wallets go for one event, up to half the account can sit there (a third before).", "autobuy.ts · MAX_PER_OUTCOME"],
      ["23 Dec (evening) · Dropper added as a trial wallet, bought like the others. It passed the monthly check all along (202 settled first buys since Nov 2024 at +19% per $1, or +8% to +10% after allowing for luck) and was left out only because it is on the list of a paper test that runs until March. Copying a wallet changes nothing in that test, so tests no longer hold a wallet back.", "Wallets page · research · roster.py"],
      ["23 Dec (afternoon) · Pings in markets past their listed end date can be approved, and auto-buy buys them like any other. The site refused them as \"Past its end date\" and filed them under Finished, but that date is usually just the day of the event: of 445 buy pings since 14 Dec, 63 came after it and none of those markets had closed. Now only a market that has really closed is refused. Copies of them did as well as any other: for outside wallets with a good record, +3.5% per $1 in 2024-25 and +7.2% in Jun-Dec 2026 (their ordinary ones +3.7% and +4.4%), and they pay out in a day or two. Expect about one a week.", "prices.ts · notNow(), pastEnd()"],
      ["23 Dec (later) · Every bet is $35 now, for every wallet, and shrinks once the account is worth under about $850 (was $75 for hand-checked wallets and $25 for trial ones, whatever the account was worth). Ando's call. It doesn't earn more, it lasts: in 8,640 simulated years from $897 the account fell under $300 in 12% of them instead of 50%, a typical year ended at $1,369 instead of $1,164, and the first 60 days earn about $22 less on average. The trial wallets have done as well as the hand-checked ones, so they no longer get less. It only holds while bets by hand stay within a tenth of the account.", "prices.ts · stakeFor()"],
      ["23 Dec · Four trial wallets added: The-Joker, pantomime, WordleAddict and Raskell, at $25, only when nothing holds the outcome. Each has 116 to 187 settled first buys since Nov 2024 at +13% to +17% per $1, or +6% to +7% after allowing for luck. From now on the list is checked once a month on each wallet's whole record: below the average wallet, it's dropped; well above it and still buying, it gets a trial. That replaces \"30 settled buys at break-even\", which was mostly luck.", "research · roster.py"],
      ["23 Dec · Auto-buy pays at most 3¢ over the ping, not 5¢, when the wallet waited with a bid that somebody sold into. When a wallet takes the offer, the market stands 2 to 4¢ higher an hour and a day later. When its waiting bid is sold into, the market stays where it bought, and the shares 3 to 5¢ over that lost 9 to 15% in four different counts. About one waiting ping in six is touched: expect some $5 to $10 per 60 days. It only ever lowers what we pay.", "autobuy.py · MAX_OVER_WAITED"],
      ["23 Dec · Crypto and sports are checked again here before a buy, from the market's own tags. When the watcher couldn't read an event's category it let the ping through: three in nine days (two Bitcoin pings, one football match). None was bought. The rule itself is the same.", "prices.ts · notNow(); watch.py · sport_fn()"],
      ["20 Dec (evening) · Bets are back to $75 for the hand-checked wallets and $25 for trial ones, a few hours after the cut below. Ando's call: the cash shortage came from one large hand bet, so the stakes stay until the account really runs short. The risk in the line below still applies.", "prices.ts"],
      ["20 Dec · Bets cut to $15 for the hand-checked wallets and $5 for trial ones (were $75 and $25). Our honest edge is about 6¢ per $1, not 12¢, and at $75 an account of $1,100 drops under $300 within a year in about half of simulated runs, even with that edge. At $15 it does in 9%. The typical result after a year is slightly better; the rare very good years are smaller.", "prices.ts"],
      ["20 Dec · Owners are told when a copied wallet leaves a bet we hold. On Monica Rambeau, Car sold in 14 pieces under $1,000 and aenews2 bought the other side, so neither showed as a sell. Message only: over 735 past bets, selling along made $474 more than holding in all but lost $687 in the last 60 days.", "exits.ts · checkExits()"],
      ["20 Dec (latest) · A buy made in the 5 minutes before a watcher's first look at a wallet (usually while it was restarting) is judged like a live one; before, it was stored silently and never auto-bought.", "watch.py · LATE_OK"],
      ["18 Dec · Car and eightpenguins are approve-only again: still pinged, Approve still buys, auto-buy skips them. Backtested under today's auto-buy rule ($75, 1 minute late, fees, held to the end), their 758 bets from 1 Jan to 13 Dec lost −$1,855 (−3.3% a bet), negative in both halves of the year, while the other hand-checked wallets made +21.5% Jun–Dec. Ando's call.", "autobuy.ts · NO_AUTO_BUY"],
      ["18 Dec · Auto-buy takes partial fills: it buys whatever is for sale at or under the price limit (ping + 5¢) and cancels the rest, instead of cancelling the whole buy when the full stake isn't there. Same limit and stakes, so a buy can only be smaller, never pricier.", "autobuy.py · buy() order_type FAK"],
      ["18 Dec · 5 trial wallets added: SnowLover7, Flipadelphia, lug, 65765757 and daydayup27, the 5 of 17 discovered wallets that made money on their own in the Oct–Dec test. Bought at $25, only when nothing holds the outcome, and judged on live results: each stays at $25 until 30 settled auto-buys at break-even or better.", "Wallets page · prices.ts · stakeFor()"],
      ["18 Dec · Trades are read off the blockchain first: over 20 minutes (14,891 trades) the chain showed a trade a median 6.7 s before the per-wallet list the watcher read, and was first every time. Polymarket's list stays as the backup. Also: Polymarket leaves a trade's event blank on ~1 in 5 trades under 6 s old, which skipped the crypto/sports hold; the event is now filled in from the market.", "chain.py · watch.py filled"],
      ["18 Dec · Wallets are checked every second (was 2): a trade waits ~0.5 s on average before it's looked at instead of ~1 s. At most 10 wallet reads a second, so adding wallets stretches the round instead of hitting Polymarket's rate limit. Speed only.", "rules.py · poll_seconds, max_rps"],
      ["18 Dec · Every fill now counts toward the $250 / $500 line. When one transaction filled several of a wallet's orders on the same outcome, the watcher counted only the first, so those buys pinged late, too small or not at all (aenews2's five fills in one Fed transaction counted as one). Same rule, counted right; the backtests had the same undercount, so live may ping a little more often and earlier.", "watch.py · keyed()"],
      ["18 Dec · Faster auto-buys, no rule change: connections to the website and Polymarket stay open between pings, and the buying computer looks a market up as soon as its ping is seen. A new connection from Australia costs ~0.6–0.9 s more than an open one. Settings → speed shows the effect.", "site.py · _http; autobuy.py · warm()"],
      ["18 Dec · Car and eightpenguins are auto-bought again, like the other hand-checked wallets ($75 a ping). Ando asked for it. They were left out on 16 Dec because they were never backtested and lost −$5.2k / −$4.0k over the 60 days before at $1k a bet.", "autobuy.ts · NO_AUTO_BUY"],
      ["16 Dec · Hand-checked wallets are bought at a flat $75 at every price (was $37.50 outside 10–50¢). Those pings made money in both backtest periods: +3.8¢ per $1 Jun–Oct, +11.8¢ Oct–Dec. Ando asked for it.", "prices.ts"],
      ["16 Dec (later) · Hand-checked wallets agreeing are auto-bought again, up to two per outcome (at most $150 on one bet): the second wallet's buy, which one-per-outcome skipped, earned +18¢ per $1 Jun–Oct and +34¢ Oct–Dec. A trial wallet is auto-bought only if nothing holds the outcome, and never blocks a hand-checked buy (trial wallets buying first cost the five ~$1k in the wallet test).", "autobuy.ts · MAX_PER_OUTCOME, onNewPing"],
      ["16 Dec · Trial wallets (anyone not hand-checked) are auto-bought at a flat $25 a ping; the hand-checked five keep $75 / $37.50. One auto-buy per outcome: if another wallet buys what auto-buy already bought, it still pings but isn't auto-bought, so agreeing wallets can't stack one big position. Wallets' sells aren't copied: holding beat selling when they sell in the backtests.", "prices.ts · stakeFor(); autobuy.ts · onNewPing"],
      ["16 Dec · Auto-buy skips pings at 90¢+: on 280 wallets we don't follow they lost money (−3.7% Oct–Dec vs +8.3% for other pings); on our five about $0 over 6 months, and they took ~19% of the cash and cap. Still pinged, Approve still buys. Pre-registered: prereg/RULES.md.", "autobuy.ts · AUTO_MAX_PRICE"],
      ["16 Dec · Auto-buy's daily cap defaults to $1,000 (was $300): the busiest backtested day in 6 months spent $938, and $300 would have cut recent profit from +$4,939 to +$759. Car and eightpenguins are never auto-bought (still pinged, Approve still buys): never backtested, rejected by the wallet search, and −$5.2k / −$4.0k over the last 60 days at $1k a bet.", "autobuy.ts · DEFAULT, NO_AUTO_BUY"],
      ["14 Dec · A wallet's first look (after a restart, or when it's added) is catch-up: stored, never buzzed. Fixes a burst of hours-old pings when the backup PC connected.", "watch.py · check_once"],
      ["14 Dec · Backup watcher on Ando's PC; the website keeps one copy of each ping and holds repeat adds itself, so a watcher that was off can't make one approvable.", "ingest/route.ts"],
      ["15 Dec · Auto-buy stakes $75 on pings at 10–50¢ and $37.50 elsewhere (was $50 flat). Same average stake, more where the money is: +$110k vs +$81k (60 days), +$104k vs +$73k (Jun–Oct) at $1,000-scale bets, still ahead without the best 2 markets and at equal risk. Worst losing stretch ~20% deeper; the 10–50¢ band was found in this same data, so some of the gain may be luck. Limit orders instead of market buys were tested too and lost in all 22 versions.", "autobuy.py · stake(); prices.ts · stakeFor()"],
      ["14 Dec · Buy lines halved to $250 (10–50¢) / $500. Pinging on a wallet's first $250 gets us into the same bets before its own buying lifts the price. +$80.8k vs +$61.0k (60 days), +$73.4k vs +$56.0k (Jun–Oct). Nearly all of it is earlier entry (+$14k / +$17k); the extra small bets about break even, so the worst losing stretch is ~$1.8k deeper.", "rules.py · min_usd, min_usd_cheap"],
      ["14 Dec · Markets ending 30+ days out held: about the same profit with much less cash tied up and smaller losing stretches.", "rules.py · max_days_to_end"],
      ["14 Dec · Crypto and sports held: those copies lost money in both periods (−$6k, −$18k).", "rules.py · skip_tags"],
      ["14 Dec · Only a wallet's first buy per market approvable; 10¢-or-less held. Copying every add piled dozens of copies into a few markets (worst losing stretch −$113k vs about −$10k).", "watch.py · held(); rules.py · longshot"],
    ],
  },
];

export default function CriteriaPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-3xl px-5 py-24 text-muted sm:px-8">Loading…</p>}>
      <Criteria />
    </Suspense>
  );
}

async function Criteria() {
  await requireUser();
  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 sm:px-8">
      <h1 className="display pt-12 text-[clamp(2.5rem,5vw,4rem)] leading-none">Ping criteria</h1>
      <p className="mt-4 pb-10 text-ink-2">
        Every rule that decides a ping, and the setting that controls it in the Polymarket-Tools repo
        (<code>alerts/</code>). To change one: edit the setting, update <code>docs/PING-RULES.md</code> and this page,
        then restart the watcher.
      </p>
      {SECTIONS.map((s) => (
        <section key={s.index} className="border-t border-line py-8">
          <p className="eyebrow text-blue">{s.index}</p>
          <h2 className="display mt-2 text-3xl leading-none">{s.title}</h2>
          {s.note && <p className="mt-4 text-ink-2">{s.note}</p>}
          <ul className="mt-4 divide-y divide-line">
            {s.rows.map(([rule, setting]) => (
              <li key={rule} className="grid gap-1 py-3 sm:grid-cols-[1fr_15rem] sm:gap-6">
                <span>{rule}</span>
                {setting && <code className="text-sm text-muted">{setting}</code>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
