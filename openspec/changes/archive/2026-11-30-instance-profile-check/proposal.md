# Instance check validates the profile

## Why
`cli.ts check <instance>` linted, typechecked and tested the instance code but never loaded its
`golem.yaml`. A profile with behaviour options that no longer exist (keep_fed lost `radius`,
`rings`, `keepBreeders`, `keepAtLeast`) passed the check and only failed when the bot started.
The autonomy gate uses the same check, so an autonomy run could push such a change.

## What changes
- Brains get an optional `validate(def, settings)`; the behaviours brain checks the variant's
  defaults, the profile's entries and the merge against the registry, the same code its `start`
  runs. `run` and `actions` call every brain's validate through `validateProfile`.
- `cli.ts check` gets a first step, `profile`: golem.yaml parsed, variant and instance code loaded
  and validated as `run` does.
- The autonomy gate runs the profile step before a custom `autonomy.check` too
  (`autonomy.checkProfile`, default true, profile only).
