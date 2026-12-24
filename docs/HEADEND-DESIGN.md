# Headend design contract

HIVE and AIMS are one professional operator headend: Gen X practicality, modern minimalism, no decorative retro effects. HIVE is the workstation; AIMS owns communications. Keep native navigation, authoritative ownership and security boundaries intact.

## Visual language

- Canvas `#061126`, surface `#0a192d`, raised `#10223a`, accent `#24c8f0`, text `#eaf7ff`, muted `#a9c1d1`.
- Operational success `#6ee7b7`, attention `#fcd34d`, danger `#fda4af`. Unknown, disabled and informational states stay neutral. Never infer health from missing evidence; provide a readable state label or accessible name.
- System sans-serif, readable metadata (12px), body (14px), page headings (18–20px); 4px spacing rhythm; restrained 6/8px radii; consistent 16/20px icons and 44px touch targets. Allow user density and accessibility preferences.
- Flat surfaces, useful hierarchy, no ornamental gradients or colour, no duplicated controls or data.

## Interaction and assurance

- Clear focus, keyboard access, reduced-motion support, quiet loading and empty states, explicit actionable errors. Keep current work and critical status visible.
- Compact contextual navigation and shared shell; long labels wrap or scroll without hiding actions. Test at 320, 360, 768 and 1440 CSS pixels, portrait/landscape and keyboard navigation.
- Treat this shared contract as the baseline for future changes. Maintain repository-specific implementation notes and visual/interaction regression checks; verify exact deployed releases. Never change production routing, security, approval, privacy or data semantics for visual polish.
