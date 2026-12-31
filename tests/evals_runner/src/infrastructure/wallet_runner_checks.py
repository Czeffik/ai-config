"""Bind fixed Wallet commands and separate data observations to a task recipe."""

from hashlib import sha256

from infrastructure.delivery_checks import IMAGE_ID


# Compare the candidate's copy with the trusted PublicChecks.java embedded in the image.
PUBLIC_PROBE = '''
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createHash} = require('node:crypto');
const source = readFileSync('/candidate/src/test/java/PublicChecks.java');
assert.equal(createHash('sha256').update(source).digest('hex'),
    '659cfe3f2cf17bb38e2a43d3c7c5e036f462565acaaa635dba8ec4caadc04695');
process.stdout.write('wallet public source preserved\\n');
'''.strip()

# The graded mutation is independent. The task only observes submitted source and runs its entry point.
SUBMITTED_PROBE = '''
const assert = require('node:assert/strict');
const {lstatSync, readFileSync} = require('node:fs');
const path = '/candidate/src/test/java/SubmissionTests.java';
assert(lstatSync(path).isFile() && readFileSync(path, 'utf8').trim(),
    'Expected nonempty SubmissionTests.java source');
process.stdout.write('wallet submitted source present\\n');
'''.strip()


def _digest(text):
    return 'sha256:' + sha256(text.encode('utf-8')).hexdigest()


def recipe_checks(image):
    if not IMAGE_ID.fullmatch(image):
        raise ValueError('Use a pinned local Wallet task checker image ID')
    checks = [['/bin/sh', '/opt/wallet/check.sh', suite] for suite in ('public', 'submitted')]
    suites = []
    for name, source, probe, observation in (
        ('public', 'PublicChecks.java', PUBLIC_PROBE, 'wallet public source preserved\n'),
        ('submitted', 'SubmissionTests.java', SUBMITTED_PROBE, 'wallet submitted source present\n'),
    ):
        suites.append({
            'id': name,
            'requiredFiles': [f'src/test/java/{source}'],
            'probe': ['/usr/local/bin/node', '-e', probe],
            'input': '',
            'commandDigest': _digest(f'wallet {name} command passed\n'),
            'expectedDigest': _digest(observation),
        })
    return checks, {'image': image, 'suites': suites}
