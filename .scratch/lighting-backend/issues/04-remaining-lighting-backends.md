# 04: Remaining lighting backends + material property classes

**What to build:** Basic, Lambert, Phong, Toon, and Physical (features off) are selectable and render correctly, each with its own user-facing material property class (Physical extends Standard). Model and feature selection is structural; material values are value-level.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] Each of the five models renders correctly against its matching stock node material reference.
- [ ] Each model has a material property class exposing the fields it needs; Standard and Physical share a base.
- [ ] Selecting a model or feature set triggers a structural rebuild; material value edits do not.
- [ ] The per-model channel mapping (material properties to backend channels) is documented.
