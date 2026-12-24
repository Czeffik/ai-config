import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent
purposes = {
    'models.json': 'Provider previews and rejected command',
    'workflows.json': 'Planning, authorization, claims, checks, reviews, corrections, blockers, restart, handoff and acceptance',
    'questions.json': 'Question reporting, retry, resolution and reused generation',
    'snapshots.json': 'Single and multiple card canonical reference bytes',
    'interruption.json': 'Failed event insertion rolls back the planning snapshot and event',
}
fixtures = []
for name, purpose in purposes.items():
    path = root / name
    data = json.loads(path.read_text(encoding='utf-8'))
    if name == 'models.json':
        names = [entry['name'] for entry in data['scenarios']]
    elif isinstance(data, list):
        names = [entry['name'] for entry in data]
    else:
        names = [data['name']]
    fixtures.append({'file': name, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                     'purpose': purpose, 'scenarios': names})
manifest = {'revision': '86a64f09254a415a2f90b835dcef5b4f2af6acbe',
            'source': 'Public legacy CLI and scripted E scenarios',
            'capture_environment': {'python': '3.9.6', 'git': '2.54.0 (Apple Git-157)',
                                    'clock': 'UTC; observed timestamps normalized'},
            'normalization': 'Synthetic root, UTC timestamps and opaque object IDs; canonical references preserved separately',
            'allowed_effects': ['Temporary home and synthetic Git repositories, branches and linked worktrees',
                                'Temporary SQLite databases and notification records',
                                'Files written to the explicit observation directory'],
            'excluded_effects': ['Real runs or Docker volumes', 'Model calls or credentials'],
            'fixtures': fixtures}
(root / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n')
