"""Prints a release description with new checksums and the update note: update_notes.py <old> <checksums> <note>"""
import re
import sys

body, sums, note = (open(p, encoding='utf-8').read() for p in sys.argv[1:4])
body = body.replace('\r\n', '\n')
for line in sums.splitlines():
    name = line.split()[1]
    body, n = re.subn(r'(?m)^[0-9a-f]{64}  ' + re.escape(name) + '$', line, body)
    if n != 1:
        sys.exit(f'{name}: found {n} checksum lines in the description, expected 1')
if note.strip() not in body:
    before, mark, after = body.partition('## Which file do I download?')
    if not mark:
        sys.exit('The description has no "Which file do I download?" heading')
    body = before.rstrip() + '\n\n' + note.strip() + '\n\n' + mark + after
print(body.rstrip())
