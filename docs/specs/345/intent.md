# Intent for #345: Spend report for AI provider usage

## Summary

Add a report to Spend that shows usage by AI provider and by each provider's models. On the
Summary tab, show AI provider usage as a bar chart next to the existing pipeline one.

## Type

Feature. Nothing is broken. This is a new view of data already recorded for every AI call.

## Goal

The owner wants to see how usage divides across AI providers and their models, alongside pipeline
usage.

Today, Summary has one **Cost over time** chart, stacked by pipeline or model, never by provider.
**Breakdown** groups by provider or by model, but can't show the models within a provider.
Comparing pipeline and provider usage means switching dropdowns.

## What must be true when it's done

- Spend has a report listing each AI provider used in the range, with its models and their cost,
  tokens and AI calls.
- The same model used through two providers is counted separately under each.
- Summary shows a provider usage bar chart beside the pipeline chart. They stack when there isn't
  room for both.
- Both follow the chosen range and the project chosen in the side menu, and the provider figures add
  up to the Summary totals.
- Providers show by name, and removed providers still appear.
- Subscription (API-equivalent) and unknown-cost calls can be told apart, not silently shown as $0.
- An empty range shows an empty message.
- The user guide is updated in the same change.

## Open questions, and what this spec assumes

The intent comment asked these questions and nobody has answered them. The spec uses the
assumptions the comment gave. The spec's reviewer can change any of them.

| Question | Assumed |
| --- | --- |
| Where does the full report go? | A new Spend tab, because the issue separates it from the Summary tab. |
| Does "usage" mean cost, tokens or calls? | The chart shows cost, like the pipeline chart. The report shows all three. |
| Is the Summary bar over time, or one total per provider? | Over time, like the current chart. |
| Does it stack by provider, or by provider and model? | By provider. Models are in the report. |
| Does the existing chart keep **Stack by** model? | Yes. |

## Related

- #242 (closed) added the API usage tab, which covers connections, not AI providers.
- #268 (closed) added trends to Spend.
