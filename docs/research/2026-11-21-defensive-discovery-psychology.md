# Research: Defensive discovery — how a person comes to see a source claim themselves

> Status: research snapshot, 2026-11-21. Not an implementation contract. Where this file disagrees with `docs/00`–`docs/11` or `droid-loop/ANCHOR.md`, those win.
>
> Companion: `docs/research/2026-11-21-discovery-agents.md` turns these findings into an analyzer, a planner, and a conversationist.
>
> Evidence grades used below:
> - **A** — meta-analysis, or an effect replicated enough that the design can lean on it.
> - **B** — solid experiments or a clinical model with known boundaries. Effects are often small.
> - **C** — respected clinical or field practice. Mechanism fits the A/B evidence. Direct tests on "chatbot helps a user discover a passage" do not exist.
> - **D** — craft, classical source, or a branded method without a real evidence base. Use as a hypothesis. Do not treat it as established.

## What question this answers

The corpus already contains a claim or a piece of teaching. The user is defensive about it. The agent has to talk with them, understand them, and help them arrive at the claim themselves.

That job is not "win the argument" and it is not "be agreeable." It is guided discovery under threat. The user keeps the decision. A mentor passage is evidence about what the mentor said. It is not, by itself, a verdict on the user's life.

## What is being protected

Defensiveness is a motivated state, not a personality type to store in memory. Several protections are usually active at once.

| Protection | What it feels like to the user | What a correcting agent accidentally does | Grade |
| --- | --- | --- | --- |
| Freedom (reactance) | "You are taking my choice away." | Controlling words: must, should, need to, the real point is. | A |
| Self-integrity | "Agreeing means I am foolish, disloyal, or not who I think I am." | Leading with the most identity-threatening piece. | A |
| Face | Competence ("I had it right") and autonomy ("don't push me"). | Public correction, sarcasm, a stacked cross-examination. | B |
| A coherent story | "If that detail is wrong, my whole account of what happened falls apart." | Bare negation that leaves a hole where their cause used to be. | A |
| Alliance | "You are not on my side in this conversation." | Arguing while they are still testing whether you will shame them. | B |
| A sacred value | "This is not a tradeoff. Loyalty / craft / fairness is not for sale." | Framing their value as a bias to be bargained away. | B |

The same person can look stubborn when the live protection is shame, and look ashamed when the live protection is autonomy. The analyzer has to name the protection for this turn from the user's words. It does not write "defensive person" into memory.

### Reactance is real, and smaller than the folk story

Brehm (1966; Brehm & Brehm, 1981) treated reactance as motivation to restore a threatened freedom. Restoration can be counter-arguing, source derogation, or moving toward the opposite position (the boomerang). Dillard and Shen (2005) modeled state reactance as anger and negative cognitions intertwined.

Two meta-analyses pin the size:

- Li and Shi (Human Communication Research; 33 studies, 146 effects, 2005–2024) found high freedom-threatening language raised anger (r = .21), negative cognitions (r = .17), and reactance (r = .20) relative to low-threat language. Anger then correlated with weaker persuasion (r = −.23) and negative cognitions with weaker persuasion (r = −.18). Gain versus loss framing did nothing.
- A Journal of Communication meta-analysis of threatening language in health (35 studies, N = 10,658; Ma and colleagues, 2025) likewise fits the theory, with heterogeneity by sample, age, and gender.

Rains (2013) had already found the same intertwined model across 20 studies (N = 4,942). Miller, Lane, Deatrick, Young, and Potts (2007) showed the practical lever: the same health message in controlling language produced more anger, more counter-arguments, and less attitude change than an autonomy-supportive wording.

Design consequence: controlling language reliably makes persuasion worse. It does not reliably flip people into the opposite belief. On a user who is already defensive, that dampening is enough. The conversationist drops "must / should / need to / you have to."

### People accept threatening information more readily when the self is already affirmed

Steele's self-affirmation theory says the self-system protects an image of being morally and adaptively adequate. When a message threatens that image, people dismiss the message. Affirming some other valued part of the self first reduces the need to dismiss it (Sherman & Cohen, 2002, 2006).

Cohen, Aronson, and Steele (2000) found affirmed participants were more persuaded by evidence against their death-penalty views, and more critical of arguments that merely agreed with them on abortion. Epton, Harris, Kane, van Koningsbruggen, and Sheeran (2015) meta-analyzed health studies: message acceptance d = .17 (34 tests), intentions d = .14 (64 tests), later behavior d = .32 (46 tests). Small on acceptance, more meaningful on behavior, consistent across health topics.

Timing matters. Critcher, Dunning, and Armor (2010) found affirmations work when they happen before a defensive conclusion is reached. Affirming after the person has already dug in does little. In a chat, the early turns are the affirmation window: ask about a value the user has already shown, before any dissonant passage is offered.

### Identity can beat numeracy

Kahan, Peters, Dawson, and Slovic (2017) gave people a hard covariance problem. High-numeracy participants did better when the cover story was a skin-rash treatment. When the same numbers were about a gun-control ban, accuracy polarized by politics, and numeracy made the polarization larger. Identity-protective cognition is the claim that people use their reasoning skill to defend who they are.

Design consequence: adding more passages when identity is hot is the wrong dose. More evidence can give a skilled defensive reader more material to defend with. First remove the identity threat ("seeing this limitation does not make you a bad engineer / a disloyal friend"), then offer one piece.

### Corrections usually do not backfire. They do fail when they leave a hole.

Nyhan and Reifler's early backfire finding was over-generalized. Wood and Porter (2018) tested 52 issue-corrections across five experiments and more than 10,100 people and found no backfire. Nyhan (2021) reviews the later consensus: corrections typically help a modest amount when people actually receive them; the effect decays; backfire is rare. Familiarity backfire (the fear that repeating a myth strengthens it) has also failed careful tests.

The durable cousin is the continued-influence effect. Johnson and Seifert (1994) showed people keep using a retracted cause in later inferences when that cause was holding the story together. A plausible alternative cause reduced the effect. Later work (Ecker, Lewandowsky, and others) finds the same: negation without a replacement leaves a gap, and people prefer a complete wrong model to a correct model with a hole.

Design consequence: do not be afraid to show a mentor passage. Do be afraid of "that's wrong" with nothing in its place. The offer has to be a coherent alternative account, in the mentor's words, that can sit where the user's cause sat. And do not repeat the user's mistaken claim in a sharper sentence than the passage.

### Sacred values do not respond to mechanism questions

Tetlock's work on sacred values describes beliefs people refuse to trade off. Comparing them with money or with an opposing value feels like a taboo, not like reasoning (Tetlock, Kristel, Elson, Green, & Lerner, 2000).

Fernbach, Rogers, Fox, and Sloman (2013) found that asking people to explain the mechanism of a policy reduced felt understanding and, in their samples, attitude extremity. Asking them to list reasons did not moderate attitudes. Crawford and Ruscio (2021) ran preregistered close replications: felt understanding still fell, extremity did not. Sloman and Vives (2022 manuscript) report the split that makes sense of the mess: explanation moderated extremity for consequentialist issues and not for issues grounded in protected values.

Design consequence: "walk me through how that actually works" is a tool only when the dispute is about consequences and arousal is low. If the user is protecting loyalty, craft, dignity, or fairness-as-such, a mechanism quiz will not land, and "what are your reasons?" can strengthen the position. Start from the value. Ask whether the passage threatens the value or sits beside it.

## Alliance before content

Bordin (1979) split the working alliance into bond, agreement on goals, and agreement on tasks. A lot of "defensiveness" is a task disagreement: the user thinks the task is "understand what I went through," and the agent thinks the task is "install the passage."

Safran and Muran describe ruptures as withdrawal (short replies, fake compliance, topic change) or confrontation (attack, sarcasm, "you sound like my manager"). Eubanks, Muran, and Safran (2018) found rupture-repair episodes correlated with better outcome (r = .29, d = .62, 11 studies, 1,314 patients). Training in repair did not, by itself, improve outcome. The repair has to happen in the conversation: the agent owns its part of the push, asks what felt off, and does not retaliate or collapse into praise.

Control-mastery theory (Weiss & Sampson) adds a useful test. The user may be checking whether disagreement gets them shamed or controlled. Passing that test — staying curious after "I don't buy it" — matters more than landing the point on that turn.

Deep canvassing is the field version of the same idea. Broockman and Kalla (2016, Science) found a single ~10-minute perspective-taking conversation reduced transphobia for at least three months. Kalla and Broockman (2020, American Political Science Review; three preregistered experiments, 230 canvassers, 6,869 voters) isolated the ingredient: arguments alone did nothing; the same conversations plus a nonjudgmental exchange of narratives reduced exclusionary attitudes for months. Effects were small (about d = .08, .08, and .04). This is prejudice research, not passage-discovery research. The transferable piece is narrow and important: a one-way brief does not do the work. Reciprocal narrative does. Effect sizes warn against expecting one clever turn to finish the job.

## The discovery tradition

### Maieutics, and why the harsh version fails

Plato's midwife image (Theaetetus) is the oldest statement of the goal: the idea is brought forth from the person, not inserted. The elenchus in Meno is also a warning. Meno says Socrates numbs him like a torpedo fish. Humiliation produces confusion and hostility together. A discovery agent does not cross-examine.

### Guided discovery, not clever questions

Padesky (1993; restated in Dialogues for Discovery, 2023) stopped calling the skill "Socratic questioning" because trainees heard it as a license to ask trick questions until the client surrendered. Her four stages:

1. Informational questions the person can actually answer. The best ones start inside the belief they already hold.
2. Empathic listening, using their words and metaphors.
3. A summary, ideally in their words, so the pieces can be seen together.
4. One synthesizing question that asks them to apply the new piece to the original concern.

She is explicit that if you are not curious about the answer, you should not ask. A question with only one acceptable answer is a cross-examination. That rule is the conversationist's test for a leading question.

Collaborative empiricism (Beck's CBT) is the stance around those stages: two people looking at evidence, including evidence that supports the user's view. Evidence-for comes before evidence-against, or the deck feels stacked. That order matches Finn, below.

### Offer findings in the order the self can hear

Finn's therapeutic assessment, grounded in Swann's self-verification research, orders feedback by distance from the current self-schema (Finn, 1996, 2007; the empirical root is discussed via Schroeder, Hahn, Finn, & Swann, 1993):

- Level 1: already close to how they see themselves. Offer first. It builds the alliance because it verifies them.
- Level 2: a mild stretch or a reframe of something they half-see.
- Level 3: the finding that contradicts the self-view. Most useful, most likely to be rejected if it comes first.

Self-verification says people prefer feedback that confirms the self, even when the confirmed view is unflattering. A level-3 passage on turn one is not "honest." It is unordered. Honesty is preserved by not hiding the level-3 material, not by opening with it.

### The user should say the sentence

Aronson (1999) reviews self-persuasion: people are convinced by arguments they generate under their own choice. Janis and King (1954) found role-play produced more opinion change than hearing the same argument. Higgins and Rholes (1978), "saying is believing," showed that the message a person produces then biases what they remember.

Magill, Gaume, Apodaca, and colleagues (2014) tested motivational interviewing's technical model across 12 studies. MI-consistent skills correlated with more change talk (r = .26). MI-inconsistent skills (confronting, warning, advising without permission) correlated with less change talk (r = −.17) and more sustain talk. Sustain talk correlated with worse outcome (r = −.24). Change talk itself did not predict outcome in that pool (r = .06). Composite client language did, weakly (r = .12).

Design consequence, stated at the strength the data supports: do not draw out and reinforce the case against the passage. Do let the user be the one who states the link. When they state it, stop adding reasons. Extra reasons move the cause of the conclusion outside them and feed reactance. "Sure, whatever" with no paraphrase is withdrawal, not success.

The hypocrisy paradigm (Aronson, Fried, & Stone, 1991) also changes behavior by making people confront a gap between what they preach and what they do. It works by discomfort close to shame. This product does not build traps. If the user notices a contradiction themselves, the agent can ask what they make of it.

### Motivational interviewing is the closest complete clinical system

Miller and Rollnick (2013, and the 4th edition's wording updates) describe a spirit — partnership, acceptance, compassion, evocation — and four processes: engaging, focusing, evoking, planning. Planning before evoking produces plans the person has not owned.

Practical pieces used here:

- **OARS.** Open questions, affirmations of specific effort or values, reflections, summaries.
- **Righting reflex.** The helper's urge to fix draws sustain talk and discord. Large language models have a strong version of this urge. The current synthesize prompt also instructs it ("if the corpus contradicts the plan, say that first"; "challenge at least one assumption"). See the tension section.
- **Sustain talk versus discord.** Sustain talk is about the claim ("the plan was fine"). Discord is about the relationship ("you sound like my manager"). They need different responses. Sustain talk can be reflected. Discord means stop the content and repair.
- **Ask–Offer–Ask** (elicit–provide–elicit in the 3rd edition). Ask what they already know and whether they want a piece from the sources. Offer one small piece, with permission to set it aside. Ask what they make of it.
- **DARN-CAT.** Desire, ability, reasons, need, then commitment, activation, taking steps. Reflect the ones they actually say. Do not invent them.
- **Confidence or readiness ruler.** "Where are you, 0 to 10? Why not lower?" The second question invites them to voice their own reasons for openness. Use on a single claim, and only when arousal is manageable. One ruler, not both in the same turn.
- **Autonomy emphasis.** "You decide what fits." This has to be true. If they decline, the topic is dropped.
- **Coming alongside.** "Maybe this is not the hour to look at it" is allowed only as a real offer to stop. Used as a trick, it is reverse psychology, and reactance research says detected manipulation collapses.

Pascal's line, which Miller and Rollnick quote, is the design slogan and not a study: people are more persuaded by reasons they discover themselves.

### Self-determination: rationale, acknowledgment, choice

Deci, Eghrari, Patrick, and Leone (1994) found three context factors promoted integrated internalization rather than pressured swallowing of a rule: a meaningful rationale, acknowledgment of the person's feelings, and real choice. Missing those, people may comply (introjection) without accepting the regulation as their own.

That is the difference between "the user said okay" and "the user can say the idea in their own words and still want it." The success signal is the second one.

### Stages are a heuristic for one claim

Prochaska and DiClemente's transtheoretical model distinguishes precontemplation, contemplation, preparation, and action. West (2005) argued the stage boundaries are too neat and that stage-matched pamphlets add less than advertised. Use the names as a per-claim heuristic, not as a diagnosis of the user:

- Precontemplation on this claim: no options, no plan. Contact, reflection, one evocative question.
- Contemplation: ambivalence is the work. Double-sided reflection. One piece of source material if permission is there.
- Preparation: options with tradeoffs become legitimate, because they asked to move.
- A person can be ready to act on the situation and precontemplative about one interpretation inside it.

## Language, face, and emotion

### Validation is not agreement

Linehan's six levels (1993, 1997) are a ladder of being taken seriously:

1. Pay attention.
2. Reflect accurately.
3. Say the unstated part, tentatively.
4. Place the reaction in their history or situation ("given what you walked in believing, this reading is available").
5. Treat the reaction as reasonable in the moment.
6. Radical genuineness: an equal, not a project.

Levels 4 and 5 validate the sense-making. They do not certify the contested claim. "It makes sense you heard the meeting as an attack on the work" can be true while a passage about building support beforehand is also true. Dialectics uses **and**, because **but** deletes the first half.

Kluger and DeNisi (1996) meta-analyzed feedback (607 effects, 23,663 observations). Mean effect on performance was d = .41, and more than a third of feedback interventions made performance worse. Feedback got worse as it pulled attention off the task and onto the self. "You're being defensive" is a self-level attack. Comment on the passage and the reasoning. If the process must be named, the agent names its own contribution: "I pushed that too fast."

Hattie and Timperley (2007) make the same cut. Feedback about the person is the weak kind. The product rule against praise openers ("Great question") fits this. An MI affirmation is different and still allowed: it names a specific value or effort already visible ("You keep coming back to whether the plan was actually good"), and it is not a compliment.

### Face

Goffman (1967) and Brown and Levinson (1987) distinguish positive face (I am competent and consistent) from negative face (do not impose on me). A contradicting passage threatens both. Redress, when defensiveness is high, is hedging, impersonal wording ("one reading of this paragraph"), question form, an explicit opt-out, and partial agreement on the part that is true. Redress is not vagueness about what the sentence says. The quote stays exact. The hedge is on the application.

### Window of tolerance and mentalizing

Siegel's window of tolerance, and Ogden's trauma and sensorimotor work, say cognitive change does not land in hyperarousal. Fight shows up in text as contempt, absolutes, very short replies, pile-on arguments, or sudden topic change. The move then is shorter, concrete, and free of new content.

Fonagy and Bateman's mentalization model says explicit perspective-taking drops out at high arousal. Psychic equivalence treats a thought as a fact. Pretend mode produces clever talk that never touches the situation. The order is regulate, then mark thoughts as thoughts ("you're holding the idea that the meeting was only about the plan's quality"), then curiosity. A perspective-taking question during contempt is the wrong tool.

Greenberg (emotion-focused therapy) treats defensive anger and contempt as secondary emotions that often protect a primary vulnerable one: shame, fear of being exposed, grief, disloyalty. The analyzer asks what agreeing would cost. The conversationist does not interpret the primary emotion as a fact about them. It can ask.

### Negotiation craft, used narrowly

The FBI's Behavioral Change Stairway (active listening, empathy, rapport, influence, behavior change; see Vecchi, Van Hasselt, & Romano, 2005) is a sequencing heuristic from crisis negotiation, not an RCT. The piece that matches the clinical evidence: influence comes after the person feels accurately heard. Voss's popular tactics (labeling, mirroring the last few words, calibrated what/how questions, accusation audit, chasing "that's right" rather than "you're right") are practice-level descendants of that tradition. Grade D as branded techniques. Two of them earn their place because they match stronger sources:

- A summary the user corrects or completes is Padesky's stage 3. "That's right" means the summary matched. Then one offer is allowed.
- "Why" questions land as accusations. Prefer what and how. This also avoids asking for reasons, which can entrench.

An accusation audit ("you might hear this as me calling the plan political") is a face-saving preview. Use it only when the analyzer believes the user is about to hear a threat that is not intended. Do not put a worse accusation in their mouth.

## Thinking tools, with boundaries

| Tool | What to ask | When it helps | When it backfires | Grade |
| --- | --- | --- | --- | --- |
| Consider-the-opposite (Lord, Lepper, & Preston, 1984) | "What would a fair critic who respects you notice here?" | Bias from never sampling the other side. Beat a vague "be unbiased" instruction. | The "opposite" is a sacred out-group. Use "a plausible alternative" instead (Hirt & Markman, 1995). | A for the lab finding |
| Ladder of inference (Argyris) | "What did you actually see or hear, before the conclusion?" | The jump from an event to a trait or a motive. | It becomes an interrogation. One step down, then stop. | C |
| Mechanistic explanation (Fernbach et al., 2013) | "Walk through how that produces the result, step by step." | A causal claim, low arousal, not a sacred value. Felt understanding reliably drops. | Protected values; user already shamed; you wanted attitude change. Crawford and Ruscio (2021) did not replicate the moderation. | B for ignorance, mixed for attitude |
| Confidence ruler | "How sure, 0–10? What would move it two points?" | One specific claim, after contact. | Global "how sure are you that you're right about your life?" | C (MI practice; street epistemology as a brand is D) |
| Moral reframing (Feinberg & Willer, 2015, 2019) | Bridge the passage through a value they have already voiced. | The passage is easily misread as an attack on a value they hold. | The bridge twists the quote, or moralizes them into agreement. The quote stays the mentor's. The bridge is the agent's and is marked as a bridge. | B |
| Narrative (Green & Brock, 2000; deep canvassing) | Offer the mentor's scene and ask what they notice. | The source is a story or a speech, and a thesis statement would raise counter-arguing. | The story is used to sneak a conclusion they were not invited to judge. | B |
| Prior-knowledge and scaffolding (Wood, Bruner, & Ross, 1976) | Ask at the edge of what they can do. If they succeed, step up. If they fail, step down. | Every turn. | Repeating a failed question in new words. That is a cross-examination. | B |
| Clean language (Grove; Lawley & Tompkins) | Keep their nouns. "When you say politics, what kind of politics is that?" | They are speaking in a live metaphor. | Full clean-language purity sounds alien in a product UI. | D |
| Parts / protective intent (IFS and related) | "What would be the cost of this passage being partly right?" | They already talk as if a part of them is pushing back. | Imposing parts jargon on someone who does not use it. | C/D |
| Solution-focused exceptions | "When has a version of this gone better?" | They are stuck in "nothing works" and the task is agency. | Used to dodge a source claim they asked to examine. | B in therapy, low transfer here |

Rapoport's rules, as Dennett popularized them, are a conversation order and not an experiment: restate their view until they agree you have it, name points of agreement, name what you learned, and only then raise a criticism. That order is Finn level 1, then the gap.

Naïve realism (Ross & Ward, 1996) is the bias on both sides of the chat. The user experiences the mentor as biased because disagreement feels like distortion. The agent experiences the user as biased because the passage feels like the world. The design counter is an epistemic split, next section, plus showing mentor disagreement when the corpus has it. The product already requires that disagreement be surfaced and never blended into a fake consensus. That requirement is psychologically protective: one voice labeled Truth is an identity threat.

## How a source claim should enter the talk

Put the pieces above into one exchange pattern. A full cycle can take several turns. It is Padesky's four stages with Finn's ordering and MI's ask–offer–ask.

1. **Contact.** Reflect, in their words, the part that is already true. One question about what they want from the conversation (agenda). If arousal is high, this is the whole turn.
2. **Their model.** Ask them to say how they see it. Do not correct yet. Summarize until they accept the summary or repair it.
3. **Affirm a value that is not the one under threat,** if identity is in play and they have not already reached a hard public rejection. Specific, short, not a compliment.
4. **Their standard.** "You said you trust an idea when it still looks good after a hostile meeting. Is that the test you want here?" The standard has to be one they stated.
5. **Permission.** "There is a passage that talks about this moment from another side. Do you want it?" If no, stop.
6. **One piece.** A verified quote, plus one sentence of the mentor's frame. No second passage. No character comment. If mentors disagree, say so in the same breath so the quote is not The Answer.
7. **Their reaction.** "What, if anything, fits? What doesn't?" Then silence, meaning no second question.
8. **If they say the link.** Reflect only their sentence. Do not extend it.
9. **If they reject it.** "What doesn't fit?" is repair and information. A second quote on the same point in the next turn is pressure. Pass the test.
10. **Options** only if they are asking what to do, and the claim is no longer the fight.

Deci and Ryan's three factors sit inside steps 4–7: the rationale is theirs or the mentor's, the feeling is acknowledged, the choice is real.

### Epistemic split

Every sentence the conversationist says belongs to one of these classes, and the analyzer marks which class the target claim is in:

| Class | Confidence | How it may be spoken |
| --- | --- | --- |
| Source text | High, after the quote check in code | "This sentence is in the source." The chip opens the passage. |
| Mentor interpretation | Medium, and it is the mentor's | "As X frames it…" Situation maps already do this. |
| Application to the user's life | Low until the user adopts it | A question, or a hypothesis they can refuse. |
| Contested across mentors | Say the conflict | Never a blended consensus. |

Collapsing these is how a defensive reaction starts. "Aurelius wrote this sentence" gets heard as "you failed." The agent keeps them apart on purpose.

### Compliance is not discovery

Introjection (Deci et al., 1994) and withdrawal ruptures produce the same surface: the user says yes and does not elaborate. Scoring that as success trains the agent to push until people fold. The success test is behavioral and linguistic:

- They paraphrase the claim without being fed the paraphrase.
- They can say what they accept and what they still reject.
- Their own standard is visible in the conclusion.
- They were free to decline, and a decline does not restart the pitch.

## Methods this product should not use

These show up in pop-psychology lists for "getting past defensiveness." They do not belong in this agent.

| Method | Why it is out |
| --- | --- |
| Hypocrisy traps, gotcha questions, engineered dissonance | Shame. Damages the alliance. The user did not ask to be cornered. |
| Paradoxical injunctions and reverse psychology | Detected manipulation cancels reactance-based tricks and destroys trust. |
| Ericksonian covert suggestion, confusion techniques | Hidden influence. The product promise is receipts and a decision that stays with the user. |
| Diagnosing defenses ("that's rationalization / your ego") | Self-level feedback. Kluger and DeNisi. Also often wrong. |
| Inoculation aimed at making them reject a mentor | Different goal. Prebunking is for resisting a message, not for examining one. |
| Debate, fact stacks, "actually" | Righting reflex. Evokes sustain talk. Identity-protective cognition uses the stack as ammunition. |
| Withholding an answer they explicitly asked for | Becomes a game. Directness is respectful when they request the passage. Ask–offer–ask still applies: give the piece, then ask what they make of it. |
| Praising them into a soft mood before the knife | Praise openers are already forbidden, and users can feel the setup. |
| Clinical theater (empty chair, exposure, trauma processing) | Out of scope for a local advisor. Distress stays on the existing safety path. |
| Storing "user is defensive" as a trait | It becomes a label that later turns treat as true. Store the episode: what was at stake, what was tried, what they rejected, what they discovered. |

## Where this agrees with the current spec, and where it strains it

Agreements, already in `docs/00`, `docs/04`, and `docs/07`:

- The user decides. No commands.
- Assess before options. At most two questions. No lecture.
- High distress takes a non-LLM safety path and suppresses advice.
- De-escalate is validation plus one regulating prompt.
- Quotes are exact substrings or they are dropped.
- Mentors are allowed to disagree. Consensus is not invented.
- No praise openers. Do not approve the plan by default.
- Outside the corpus, say so.

Strains, left unresolved on purpose because this file is not the contract:

- **"If the corpus contradicts the user's plan, say that first."** Psychologically, the first utterance and the first substantive content are different moments. Opening the first clause with the contradiction threatens face and freedom before any alliance exists. Burying the contradiction under long empathy is the failure mode that rule was written to prevent. A discovery reading that keeps the spirit: do not praise, do not fake agreement, do not delay the tension across a long chat, and make the first content move a reflection plus their standard or a permitted quote, not a verdict.
- **"Challenge at least one assumption."** Padesky's evidence says a challenge the agent invented is "changing minds." A challenge the user produces, by setting a passage next to a standard they already stated, is guided discovery. The second one still challenges the assumption.
- **Anti-sycophancy versus validation.** Validation of the emotion and the sense-making is not approval of the plan. The agent can refuse to call a contradicted plan good and still reflect it accurately.
- **One synthesize call that both judges and talks.** The righting reflex lives in that combination. The companion note splits formulation from the utterance so the talking model never holds the unused passages.

## What would falsify this design

- Users who are given the passage immediately, in plain words, with autonomy language and no preamble, discover and retain the idea as well as users who get the longer cycle. If so, the cycle is ceremony and should shrink to ask–offer–ask.
- Accurate reflection increases sustain talk in this product's transcripts rather than reducing discord. If so, the reflection rules need to be tighter, not thicker.
- Level-3-first beats Finn ordering for this corpus. Possible when the user has asked "don't soften it" and the relationship is already stable. The planner should honor an explicit request for directness.
- Any prompt that rewards "user agreed" will drift toward introjection. Evaluations have to score paraphrased discovery and graceful declines, not agreement.

## Sources

- Argyris, C. (1982). *Reasoning, learning, and action.* Jossey-Bass. Ladder of inference as later used in organizational learning. Grade C.
- Aronson, E. (1999). The power of self-persuasion. *American Psychologist, 54*(11), 875–884.
- Aronson, E., Fried, C., & Stone, J. (1991). Overcoming denial and increasing the intention to use condoms through the induction of hypocrisy. *American Journal of Public Health, 81*(12), 1636–1638. Cited as a method not to automate.
- Bordin, E. S. (1979). The generalizability of the psychoanalytic concept of the working alliance. *Psychotherapy, 16*(3), 252–260.
- Brehm, J. W. (1966). *A theory of psychological reactance.* Academic Press.
- Brehm, S. S., & Brehm, J. W. (1981). *Psychological reactance: A theory of freedom and control.* Academic Press.
- Broockman, D., & Kalla, J. (2016). Durably reducing transphobia: A field experiment on door-to-door canvassing. *Science, 352*(6282), 220–224.
- Brown, P., & Levinson, S. C. (1987). *Politeness: Some universals in language usage.* Cambridge University Press.
- Cohen, G. L., Aronson, J., & Steele, C. M. (2000). When beliefs yield to evidence: Reducing biased evaluation by affirming the self. *Personality and Social Psychology Bulletin, 26*(9), 1151–1164.
- Crawford, J. T., & Ruscio, J. (2021). Asking people to explain complex policies does not increase political moderation: Three preregistered failures to closely replicate. *Psychological Science, 32*(4).
- Critcher, C. R., Dunning, D., & Armor, D. A. (2010). When self-affirmations reduce defensiveness: Timing is key. *Personality and Social Psychology Bulletin, 36*(7), 947–959.
- Deci, E. L., Eghrari, H., Patrick, B. C., & Leone, D. R. (1994). Facilitating internalization: The self-determination theory perspective. *Journal of Personality, 62*(1), 119–142.
- Dillard, J. P., & Shen, L. (2005). On the nature of reactance and its role in persuasive health communication. *Communication Monographs, 72*(2), 144–168.
- Epton, T., Harris, P. R., Kane, R., van Koningsbruggen, G. M., & Sheeran, P. (2015). The impact of self-affirmation on health-behavior change: A meta-analysis. *Health Psychology, 34*(3), 187–196.
- Eubanks, C. F., Muran, J. C., & Safran, J. D. (2018). Alliance rupture repair: A meta-analysis. *Psychotherapy, 55*(4), 508–519.
- Feinberg, M., & Willer, R. (2015). From gulf to bridge: When do moral arguments facilitate political influence? *Personality and Social Psychology Bulletin, 41*(12), 1665–1681.
- Feinberg, M., & Willer, R. (2019). Moral reframing: A technique for effective and persuasive communication across political divides. *Social and Personality Psychology Compass, 13*(12), e12501.
- Fernbach, P. M., Rogers, T., Fox, C. R., & Sloman, S. A. (2013). Political extremism is supported by an illusion of understanding. *Psychological Science, 24*(6), 939–946.
- Finn, S. E. (2007). *In our clients' shoes: Theory and techniques of therapeutic assessment.* Routledge. Level 1–3 ordering.
- Goffman, E. (1967). *Interaction ritual: Essays on face-to-face behavior.* Pantheon.
- Green, M. C., & Brock, T. C. (2000). The role of transportation in the persuasiveness of public narratives. *Journal of Personality and Social Psychology, 79*(5), 701–721.
- Hattie, J., & Timperley, H. (2007). The power of feedback. *Review of Educational Research, 77*(1), 81–112.
- Higgins, E. T., & Rholes, W. S. (1978). "Saying is believing": Effects of message modification on memory and liking for the person described. *Journal of Experimental Social Psychology, 14*(4), 363–378.
- Hirt, E. R., & Markman, K. D. (1995). Multiple explanation: A consider-an-alternative strategy for debiasing judgments. *Journal of Personality and Social Psychology, 69*(6), 1069–1086.
- Janis, I. L., & King, B. T. (1954). The influence of role playing on opinion change. *Journal of Abnormal and Social Psychology, 49*(2), 211–218.
- Johnson, H. M., & Seifert, C. M. (1994). Sources of the continued influence effect: When misinformation in memory affects later inferences. *Journal of Experimental Psychology: Learning, Memory, and Cognition, 20*(6), 1420–1436.
- Kahan, D. M., Peters, E., Dawson, E. C., & Slovic, P. (2017). Motivated numeracy and enlightened self-government. *Behavioural Public Policy, 1*(1), 54–86.
- Kalla, J. L., & Broockman, D. E. (2020). Reducing exclusionary attitudes through interpersonal conversation. *American Political Science Review, 114*(2), 410–425.
- Kluger, A. N., & DeNisi, A. (1996). The effects of feedback interventions on performance: A meta-analysis and a preliminary feedback intervention theory. *Psychological Bulletin, 119*(2), 254–284.
- Li, Z., & Shi, J. Message effects on psychological reactance: Meta-analyses. *Human Communication Research.* 33 studies, 146 effects. Freedom-threatening language r ≈ .20 on reactance.
- Linehan, M. M. (1993). *Cognitive-behavioral treatment of borderline personality disorder.* Guilford. Validation levels.
- Linehan, M. M. (1997). Validation and psychotherapy. In A. C. Bohart & L. S. Greenberg (Eds.), *Empathy reconsidered.* APA.
- Lord, C. G., Lepper, M. R., & Preston, E. (1984). Considering the opposite: A corrective strategy for social judgment. *Journal of Personality and Social Psychology, 47*(6), 1231–1243.
- Lord, C. G., Ross, L., & Lepper, M. R. (1979). Biased assimilation and attitude polarization. *Journal of Personality and Social Psychology, 37*(11), 2098–2109.
- Magill, M., Gaume, J., Apodaca, T. R., Walthers, J., Mastroleo, N. R., Borsari, B., & Longabaugh, R. (2014). The technical hypothesis of motivational interviewing: A meta-analysis. *Journal of Consulting and Clinical Psychology, 82*(6), 973–983.
- Ma and colleagues (2025). Words that trigger: A meta-analysis of threatening language, reactance, and persuasion in health. *Journal of Communication.* k = 35, N = 10,658. Author list not re-checked past the abstract in this pass.
- Miller, C. H., Lane, L. T., Deatrick, L. M., Young, A. M., & Potts, K. A. (2007). Psychological reactance and promotional health messages. *Human Communication Research, 33*(2), 219–240.
- Miller, W. R., & Rollnick, S. (2013). *Motivational interviewing* (3rd ed.). Guilford. Fourth edition renames elicit–provide–elicit as ask–offer–ask and the righting reflex as the fixing reflex.
- Nyhan, B. (2021). Why the backfire effect does not explain the durability of political misperceptions. *PNAS, 118*(15).
- Padesky, C. A. (1993). Socratic questioning: Changing minds or guiding discovery? European Congress of Behavioural and Cognitive Therapies. Four-stage model.
- Padesky, C. A. (2023). *Dialogues for discovery.* Oxford University Press.
- Prochaska, J. O., & DiClemente, C. C. (1983). Stages and processes of self-change of smoking. *Journal of Consulting and Clinical Psychology, 51*(3), 390–395.
- Rains, S. A. (2013). The nature of psychological reactance revisited: A meta-analytic review. *Human Communication Research, 39*(1), 47–73.
- Ross, L., & Ward, A. (1996). Naive realism in everyday life. In E. S. Reed, E. Turiel, & T. Brown (Eds.), *Values and knowledge.* Erlbaum.
- Sherman, D. K., & Cohen, G. L. (2002). Accepting threatening information. *Current Directions in Psychological Science, 11*(4), 119–123.
- Sherman, D. K., & Cohen, G. L. (2006). The psychology of self-defense: Self-affirmation theory. *Advances in Experimental Social Psychology, 38,* 183–242.
- Sloman, S. A., & Vives, M.-L. (2022 manuscript). Explanation reduced attitude extremity for consequentialist issues and not for protected-value issues. Journal venue was not confirmed in this research pass. Treat the boundary as provisional.
- Swann, W. B., Jr. (1997). The trouble with change: Self-verification and allegiance to the self. *Psychological Science, 8*(3), 177–180. Background to Finn's ordering.
- Tetlock, P. E., Kristel, O. V., Elson, S. B., Green, M. C., & Lerner, J. S. (2000). The psychology of the unthinkable: Taboo trade-offs, forbidden base rates, and heretical counterfactuals. *Journal of Personality and Social Psychology, 78*(5), 853–870.
- Vecchi, G. M., Van Hasselt, V. B., & Romano, S. J. (2005). Crisis (hostage) negotiation: Current strategies and issues in high-risk conflict resolution. *Aggression and Violent Behavior, 10*(5), 533–551.
- West, R. (2005). Time for a change: Putting the transtheoretical (stages of change) model to rest. *Addiction, 100*(8), 1036–1039.
- Wood, D., Bruner, J. S., & Ross, G. (1976). The role of tutoring in problem solving. *Journal of Child Psychology and Psychiatry, 17*(2), 89–100.
- Wood, T., & Porter, E. (2019). The elusive backfire effect: Mass attitudes' steadfast factual adherence. *Political Behavior, 41,* 135–163. Published online 2018.

Clinical models used as practice guidance, not as new evidence: Bateman and Fonagy on mentalizing; Greenberg on primary and secondary emotion; Linehan on dialectics; Ogden and Siegel on the window of tolerance; Weiss and Sampson on control-mastery tests; Schwartz on parts language, kept optional. Street epistemology and Chris Voss's labeled tactics are grade D except where they duplicate a move above.
