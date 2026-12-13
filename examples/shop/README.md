# Example profile: "shop"

A made-up project showing what a profile contains. Copy it, edit the repos and labels, and run:

```bash
mkdir -p ~/.vicrew/shop && cp examples/shop/vicrew.config.json ~/.vicrew/shop/
vicrew setup --profile shop
vicrew doctor --profile shop
vicrew report --dry-run --profile shop
```

Real projects keep their profile (and notes, playbooks, knowledge) privately under `~/.vicrew/<name>/`,
never in this repository.
