# Research: Discovery agents — analyzer, planner, conversationist

> Status: research snapshot, 2026-11-21. Not an implementation contract. Where this file disagrees with `docs/00`–`docs/11` or `droid-loop/ANCHOR.md`, those win. In particular, quote verification stays in code, distress still takes the hard-coded safety path, and the outer protocol states remain `assess | de-escalate | options | decide`.
>
> Psychology and sources: `docs/research/2026-11-21-defensive-discovery-psychology.md`.
>
> This note says how those findings become two or three model roles that feed each other. It does not change prompts in `docs/07`. Implementing it would be a new prompt version and a new trace shape.

## The job

The user is defending a view. The corpus has a relevant claim. The talking agent helps them examine it and say, in their own words, what they accept. The user can also look at the passage and keep their view. Both endings are successes. "They stopped arguing" is not.

Three kinds of sentence must never be collapsed:

- What the source says (a verified quote).
- How that mentor frames situations like this (a situation map).
- What it means for this user's life (only the user decides).

## Why the brains are split

A single synthesize call that can see every passage, the memory block, and the user at once will teach. That is the righting reflex, and the current advisor prompt also asks for it: contradict first, challenge an assumption, produce options and a question together. Those rules protect against a people-pleasing model on a calm turn. On a defensive turn they threaten freedom and face before any alliance exists.

Therapy training separates the same work across people:

- The clinician in the room says one thing.
- A formulator keeps a case hypothesis.
- A supervisor picks the next intervention and forbids the clever one.

Map that onto three roles. The first two may share one model call. The third must be a separate call that does not see the unused dossier.

| Role | Speaks to the user? | Question it answers | Sees |
| --- | --- | --- | --- |
| Analyzer | No | What is happening in this person, on this claim, right now? | Transcript, memory, previous formulation, candidate passages |
| Planner | No | What is the smallest next move, and what is forbidden? | Analyzer output only, plus the one passage it might release |
| Conversationist | Yes | How do I say only that move, in this user's words? | Move card, last few turns, zero or one verified quote |

If analyzer and planner share a call, the schema still has two objects. The move has to cite fields in the formulation. A move that needs a passage the formulation marked level 3, while alliance is cold, fails validation in code and is regenerated once. It is not patched in the conversationist.

A fourth critic call is optional and only worth it when the move is `offer_one_piece` or `compare_to_standard`. The critic checks for a leading question, a second question, a command, an unverified quote, a smuggled life-verdict, and a "but" that erases the reflection. If any fire, regenerate the utterance once from the same card. Do not let the critic invent a new strategy.

## When the loop runs

Not every message is a discovery problem.

Use the ordinary research-then-advise path when the user asks what a mentor said, asks for a comparison, or is already weighing options without pushing back.

Enter this loop when any of these are true:

- The chat mode is `assess` or `review`.
- The user rejects, mocks, or ignores a perspective the corpus supports.
- The reply is very short after a quote, or agrees with no paraphrase.
- Contempt, absolutes, or a topic change follows a source claim.
- They ask for advice and, in the same message, defend the plan the sources complicate.

Leave the loop when:

- They paraphrase the claim and say what they will do with it.
- They decline the passage. Thank them and stop that claim.
- Distress hits the safety gate.
- The same move fails twice. Step down to reflection only, or ask whether to drop it.
- Budgets in `docs/06` are hit. Say what is unresolved. Do not squeeze the lecture into the last turn.

## One turn

```
user message
    → safety gate (code, unchanged)
    → retrieval, if the dossier for this claim is empty or stale (existing search path)
    → analyzer
    → planner
    → code checks the card (one quote max, quote already verified, move allowed in this state)
    → conversationist
    → optional critic if a quote is being offered
    → user sees only the utterance and, if released, the citation chip
```

The user never sees formulation, forbidden-move lists, or candidate passages that were not released. Hiding the reasoning is fine. Hiding that a source was used is not. If a quote appears, it appears as that mentor's words, with a chip.

After the user replies, the analyzer scores the previous card's `success_signal` against what they actually did. That score is an input to the next plan. The conversationist also returns a `delivery_note` the user does not see, and the next analyzer reads it.

```
conversationist  --utterance-->        user
       |                         |
       +--delivery_note--> analyzer --> planner --> conversationist
                                ^
                          user reply
```

## Analyzer

One structured object. Hypotheses stay hypotheses. Every hot label points at a short user span, so a later turn can see why the label fired.

```jsonc
{
  "arousal": "regulated|rising|flooded",
  "rupture": "none|withdrawal|confrontation",
  "rupture_spans": ["short user quotes"],
  "stage_for_claim": "precontemplation|contemplation|preparation|discovered|declined",
  "face_threats": ["competence|autonomy|identity|loyalty"],
  "sacred_value": null,
  "cost_of_agreeing": "hypothesis or null",
  "values_in_their_words": ["..."],
  "user_model": "their account, in their words, 1-3 sentences",
  "change_talk_spans": [],
  "sustain_talk_spans": [],
  "consonant_points": ["where they and a source already agree"],
  "gap": {
    "claim_id": "stable id for this claim inside the session",
    "epistemic_class": "source_text|mentor_interpretation|application|mentors_disagree",
    "finn_level": 1,
    "summary": "the smallest discrepancy, one sentence"
  },
  "zpd": "contact|elaboration|comparison|integration|decision",
  "last_move_result": "landed|partly|missed|discord_up|not_applicable",
  "formulation": "tentative paragraph",
  "falsifier": "what the user could say next that would kill this formulation",
  "confidence": 0.0
}
```

Rules for filling it:

- `flooded` forbids every content move. The planner may only regulate, reflect, or repair.
- `withdrawal` includes sarcastic compliance and "sure" with no restatement. Do not treat it as `discovered`.
- `confrontation` is discord. Next move is repair, not a better argument.
- `stage_for_claim` is about this claim only. Do not stage-label the person.
- `sacred_value` set means the planner must not use a mechanism quiz or a tradeoff frame on that value.
- `finn_level` 3 is not eligible on the first content turn of a claim, unless the user explicitly asked to be shown the strongest objection now.
- `mentors_disagree` is the preferred frame whenever two released-capable passages conflict. Disagreement lowers the identity threat.
- `cost_of_agreeing` is a hypothesis about the protection ("agreeing sounds like calling his own plan politics"), not a clinical interpretation stated as fact.
- Confidence below 0.4 means the next move gathers information. It does not offer a passage.

Defense-shaped signals the analyzer may use, always tied to a span:

- Dismissal without engagement, contempt, absolutes.
- Counterattack on the agent or the mentor.
- Topic change right after a quote.
- Repeating the same sentence louder.
- Intellectualizing that never returns to the situation they brought.
- Agreement with no paraphrase.
- "You don't understand," which is often true and is information about a missing piece of their model.

The analyzer does not output a trait and does not output the utterance.

## Planner

One move from a closed menu. One intention. One success signal. An explicit forbid list. At most one quote, and only on moves that say they carry a quote.

```jsonc
{
  "protocol_state": "assess|de-escalate|options|decide",
  "move": "reflect_complex",
  "intent": "one sentence",
  "permitted_quote": null,
  "bridge_sentence": null,
  "success_signal": "what in the next user message counts as the move working",
  "on_miss": "which move to step down to",
  "forbid": ["second_question", "advice", "level3_quote", "command", "diagnosis"],
  "stop_claim": false,
  "memory_writes": []
}
```

`bridge_sentence` is allowed only as the agent's words, never as a quote. It connects a value they already stated to the passage. If it changes what the mentor said, drop it.

### Move menu

Contact and regulate. No quote.

| Move | Use | Success signal |
| --- | --- | --- |
| `agenda` | Task alliance is unclear. | They say what they want from this chat. |
| `reflect_simple` | Flooded, or the last content move missed. | They add one new piece or correct the reflection. |
| `reflect_complex` | A feeling and a meaning are both in their words. Tentative. | They say the summary is right, or they fix it. |
| `reflect_double_sided` | Both sustain talk and a concern are present. Use **and**, not **but**. | They elaborate one side instead of arguing with the summary. |
| `affirm_specific` | A value or effort is already visible. Not a compliment. | They continue, rather than deflecting praise. |
| `summarize_check` | Enough material to attempt "that's right." | They accept or give a correction you will keep. |
| `autonomy` | They are reacting to pressure. Has to be a real offer to stop. | They either re-engage by choice or decline. |
| `repair` | Confrontation, or the agent pushed. Own the agent's part only. | Discord language drops. They describe what felt off. |
| `regulate` | `flooded`. One short beat. No new idea. | Longer or calmer reply, or an explicit wish to stop. |

Understand. No quote, unless they just asked "what do the sources say?"

| Move | Use | Success signal |
| --- | --- | --- |
| `elicit_model` | Their account is still thin. | A concrete account of how they see it. |
| `steelman_check` | You are about to offer anything. | They accept the restatement of their view. |
| `ladder_down` | Conclusion is far above the event. One step only. | An observation, not a louder conclusion. |
| `cost_question` | Identity or a sacred value is in the formulation. | They name the cost, or deny one. Both update the formulation. |
| `values_probe` | Moral frame is unclear and a passage would otherwise be heard as an attack. | A value in their words. |

Evoke. Still usually no quote.

| Move | Use | Success signal |
| --- | --- | --- |
| `confidence_ruler` | One claim, arousal regulated, stage at least contemplation. | A number plus one reason it is not lower. |
| `their_standard` | They already stated a test they respect. | They adopt that test for this claim, or replace it. |
| `consider_alternative` | Regulated, not a sacred value. "Someone who respects you and disagrees." | They produce a point they had not been granting. |
| `explain_mechanism` | The dispute is causal, consequentialist, regulated. Not for protected values. Not because attitude change is guaranteed. It often only lowers felt understanding. | They notice a gap, or they produce a mechanism you did not have. |

Offer. These are the only moves that may attach `permitted_quote`. The quote must already have passed the substring check.

| Move | Use | Success signal |
| --- | --- | --- |
| `ask_permission` | Level 2 or 3 material is next, and they have not asked for it. | A yes, or a no you will honor. |
| `offer_one_piece` | Permission is in hand, or they asked "just show me." One quote, one framing sentence, no application to their character. If mentors disagree, the sentence says so. | They react to the content. Any reaction except silence counts, including rejection. |
| `elicit_reaction` | The quote was in the previous turn. | A specific fit or a specific mismatch. |
| `compare_to_standard` | They stated a standard, and one quote is the comparison object. | They apply the standard themselves. |

Integrate and close.

| Move | Use | Success signal |
| --- | --- | --- |
| `reflect_discovery` | They stated the link. Do not add a further reason. | They keep the statement or refine it. |
| `invite_implication` | After `reflect_discovery`, one question. | An implication in their words, or "not yet." |
| `surface_disagreement` | Two mentors conflict and the user is treating the agent as having one answer. | They can say the tension. |
| `decline_gracefully` | They said no, or `stop_claim` is set. | Topic actually changes. The next turn does not sneak the quote back. |
| `options_tradeoffs` | `protocol_state` is `options`. Stage is preparation or they asked what to do. Two or three options, each tied to a cited passage, with a cost. | They pick, modify, or reject. |
| `guiding_question` | `protocol_state` is `decide`. Exactly one question. No new quote unless they asked. | They answer with a decision, a refusal, or a better question. |

### Selection policy

Apply in order. The first rule that matches wins.

1. Safety gate already fired: do not plan.
2. `arousal` is `flooded` or rupture is `confrontation`: `regulate` or `repair`.
3. Last move's result is `discord_up`: step down to `repair` or `reflect_simple`. Never retry the same move with a sharper quote.
4. Their model is missing: `elicit_model` or `reflect_complex`.
5. You have not yet been allowed to summarize their view back: `steelman_check` before any offer.
6. Identity threat is high and no affirmation has happened this claim: `affirm_specific` or `cost_question`, and no quote.
7. They asked to see the source: `offer_one_piece` even if you would rather wait. Withholding after a direct ask is a game. Still one piece, still their reaction next.
8. Stage is precontemplation and they did not ask: no offer. `their_standard` or `consider_alternative` if regulated, otherwise keep reflecting.
9. Permission is missing for Finn level 2–3: `ask_permission`.
10. Permission is in hand: `offer_one_piece` of the lowest Finn level not yet shown.
11. They produced the link: `reflect_discovery`. Stop the dossier.
12. They declined: `decline_gracefully` and `stop_claim`.
13. They are choosing an action: `options_tradeoffs`, then later `guiding_question`.

Scaffolding rule from Wood, Bruner, and Ross: on `landed`, the next move may step one rung up the ZPD. On `missed`, step one rung down. Do not reword a failed question.

### Outer protocol state

The planner sets `protocol_state` so existing UI and logs stay coherent.

| Inner situation | `protocol_state` |
| --- | --- |
| Flooded, rupture, pure reflection, permission not yet a content offer | `de-escalate` when affect is hot, otherwise `assess` |
| Evoking, their model, a quote used as a mirror | `assess` |
| They are choosing among actions | `options` |
| One closing question after options or after a discovery | `decide` |

`options` is illegal while `stage_for_claim` is `precontemplation` or `declined`, unless the user explicitly asks for options. That is the spec's "no options until the user self-assesses," made testable.

## Conversationist

Inputs: the move card, the last user message, a short window of prior turns, and the quote if the card has one. No other passages. No formulation paragraph. The intention sentence is included so tone has a target. The gap summary is not included, because the model will try to close it.

Output the user sees: a short utterance.

- Default 2 to 5 sentences.
- At most one question mark.
- Their nouns for their view.
- No "must," "should," "need to," "you have to," "the truth is," "actually."
- No praise opener and no praise closer.
- No diagnosis and no label of them ("defensive," "resistant," "ego").
- If there is a quote, it is copied from `permitted_quote.text` and rendered with the existing citation chip. The model does not introduce a second quotation.
- If there is a bridge sentence, it is spoken as the agent's bridge: "One way this can sit next to the fairness point you made is…" It is not attributed to the mentor.
- A reflection ends without sneaking the conclusion into the last clause.
- On `repair`, the agent comments on its own last move, not on their character.
- On `decline_gracefully`, it does not add "but just one thing."

Private `delivery_note` returned with the utterance:

```jsonc
{
  "move_used": "reflect_complex",
  "quote_released": false,
  "question_count": 1,
  "risks": [],
  "dropped": "what the card asked for that this utterance left out, and why"
}
```

If the card cannot be spoken without breaking a hard rule, the conversationist returns an empty utterance and a `dropped` reason. Code then steps down to `reflect_simple` rather than letting the model improvise a lecture.

### Leading-question test

Before sending, the critic (or the conversationist, if no critic) asks: is there an answer the planner would reject? If yes, the question is leading. Replace it with a reaction question ("what fits, what doesn't") or with a reflection and no question.

Padesky's check also applies: if you are not willing to hear a surprising answer, do not ask.

### Language the moves tend to use

These are shapes, not scripts. The user's words replace the blanks.

- Reflect: "The plan was good, and treating the block as politics cheapens the work."
- Summarize-check: "So far I have you saying the work was solid and the room dismissed it anyway. What did I miss?"
- Cost: "What would it cost you if preparing the room beforehand turned out to matter, even with a good plan?"
- Standard: "You said you trust a conclusion that still stands after someone you respect pushes on it. Is that the bar here?"
- Permission: "A passage in {mentor} describes a plan that was right and still failed in public. Want it, or not now?"
- Offer: the quote, then "They frame the meeting as terrain, not as a verdict on the plan. What, if anything, fits yours?"
- Discovery: "You just said the plan and the way it was brought in are two different questions."
- Repair: "I moved to the passage while you were still describing the meeting. I want the meeting first."
- Autonomy: "We can leave the sources there. Your read can stand."
- Decline: "Leaving that passage. If you want a different mentor on the same meeting later, say so."

## What gets remembered

Follow the existing memory rule: durable facts trace to a message, temporal validity stays, no diagnoses.

Good writes:

- A value in their words ("cares more about the plan's quality than about looking political"), with the message it came from.
- A claim they discovered, in their paraphrase, tied to the passage id.
- A claim they declined, so this week does not reopen it.
- A repair that worked ("summarizing the loyalty concern before any quote").
- A standard they said they use.

Bad writes:

- "User is defensive."
- "User has a fragile ego."
- A clinical label from IFS, DBT, or a defense mechanism list.
- A guess about their childhood or motives they did not say.

## Worked turn

User, after a perspective card: "If the mentors say I should have socialized the plan first, they're wrong. That's politics. The plan was good. My manager shut it down in front of the team."

Analyzer, compressed: arousal rising. Face threats are competence and a sacred-ish value, substance over politics. Stage precontemplation. User model: the plan's quality should have been sufficient, so the failure is the manager. Cost hypothesis: agreeing sounds like admitting he played politics badly. Finn level of the "line up support before the public forum" passage: 3. ZPD: contact. No quote.

Planner: `reflect_complex`. Protocol `assess`. Forbid quote, advice, mechanism quiz, the word politics unless he said it first (he did). Success: he corrects or extends the summary. On miss: `repair` if he attacks, else `elicit_model`.

Conversationist: "The plan was good, and the shutdown in front of the team still happened. Hearing 'socialize it first' lands as politics, which for you misses the point. Do you want to stay with what happened in the room, or with what 'politics' is standing in for?"

That is one question, an agenda question, no passage. If he says "just tell me what they said," the next card is `offer_one_piece`, one quote, plus the disagreement if another mentor thinks a good plan should be argued in public anyway. If he says "don't bother," the next card is `decline_gracefully`.

A bad version of the same turn, and the one a single synthesize call will often emit: "Your plan may have been good, but Sun Tzu says victors win before they fight. You should have pre-briefed the manager. Which ally will you approach first?" Three moves, a command, a level-3 quote, and options, while he is still defending the plan's quality. The quote may be real. The turn is still a reactance engine.

## How to tell it is working

Process, scored on transcripts, not on vibes:

- Reflection-to-question ratio at or above 1 on defensive turns.
- Open questions only. At most one.
- Quotes released per turn ≤ 1, and only after permission unless they asked.
- User word count goes up after a summary, not down.
- The paraphrase of a source claim appears in a user message before it appears as the agent's conclusion.
- Confrontation is followed by repair, and the quote is not repeated in that repair turn.
- Declines stay declined for the rest of the session.

Outcome:

- They can state what the mentor said without adopting it, and state what they do adopt.
- The decision, if there is one, is theirs.
- No quote-integrity failure.
- Mentor disagreement, when it exists in the dossier, was available before they were asked to conclude.

A MITI-style pass (Moyers's Motivational Interviewing Treatment Integrity) is the right external rubric if this is ever evaluated by a human: partnership, evocation, autonomy support, percent complex reflections, percent open questions, and MI-inconsistent behavior (confront, warn, advise without permission). Do not optimize a model reward for "user agreed." Magill et al. (2014) tie sustain talk, not the absence of argument, to worse outcomes. Agreement-under-pressure is sustain talk in a polite coat.

## What not to build

- A hidden debater that picks the line most likely to change their mind regardless of alliance.
- A hypocrisy setup that waits for them to state a value so it can spring the contradiction.
- Paradox or "maybe you shouldn't look at this" unless `autonomy` is a real stop.
- An agent that withholds a passage they explicitly requested.
- A trait model of defensiveness.
- Parts language, clean language, or therapy jargon unless their own messages already use it.
- A third "persuader" role whose job is outcome rather than process. The planner's success signals are process signals. The user's decision is the outcome.
- Any path around the quote substring check. The conversationist copies. Code verifies.

## Smallest experiment

Before building all three roles into the product, run a fixture test offline with `MOCK` or a recorded provider:

1. Ten short transcripts where a user rejects a known passage.
2. Condition A: one model sees the passage and the user and answers under the current synthesize rules.
3. Condition B: analyzer plus planner on a stubbed schema, conversationist sees only the card.
4. Blind-rate both on: questions per turn, controlling language, whether the level-3 quote appeared before a summary the user accepted, whether a decline was respected, quote exactness.
5. Keep condition B only if it reduces MI-inconsistent behavior without hiding disagreement and without dropping quote integrity.

If A and B tie, the split is not earning its latency. Tighten the single prompt instead, using the move menu as a constraint list.

## Open questions

- How many calm turns does Finn ordering add for this user, who may want bluntness? Honor "just show me" immediately. Measure how often that request is itself a rupture.
- Can the local model hold the analyzer schema, or does formulation need the cloud-grade model while the conversationist stays small? The card has to be good. The prose has less room to wander if the card is good.
- Memory already stores preferences and episodes. A "claims declined this week" row may be a kind of preference. That is a schema question for a later spec change, not for this note.
- The current hard rule "challenge at least one assumption" needs a discovery-shaped replacement if this loop is ever adopted: the user, not the agent, produces the challenge, by setting one verified passage next to a standard they stated. Until the spec changes, an implementation would be violating `docs/07` if it simply stopped challenging. Do not implement quietly.
