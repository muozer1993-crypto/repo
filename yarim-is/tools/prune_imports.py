"""Remove import specifiers eslint reports as unused. Usage: prune_imports.py <eslint-json> """
import json, re, sys
report = json.load(open(sys.argv[1], encoding='utf-8'))
for f in report:
    names = set()
    for m in f['messages']:
        if m.get('ruleId') == '@typescript-eslint/no-unused-vars':
            mm = re.match(r"'([A-Za-z_$][\w$]*)' is defined but never used", m['message'])
            if mm:
                names.add(mm.group(1))
    if not names:
        continue
    path = f['filePath']
    text = open(path, encoding='utf-8').read()
    out = []
    pos = 0
    # every import statement with a braces list (single or multi line)
    pattern = re.compile(r"^import (type )?\{([^}]*)\} from ('[^']+');\n", re.M)
    removed = set()
    def fix(m):
        is_type, body, source = m.group(1) or '', m.group(2), m.group(3)
        multi = '\n' in body
        specs = [s.strip() for s in body.split(',') if s.strip()]
        kept = []
        for s in specs:
            local = s.split(' as ')[-1].strip()
            local = re.sub(r'^type\s+', '', local)
            if local in names:
                removed.add(local)
            else:
                kept.append(s)
        if not kept:
            return ''
        if multi and len(', '.join(kept)) > 90:
            return 'import ' + is_type + '{\n' + ''.join('  ' + s + ',\n' for s in kept) + '} from ' + source + ';\n'
        return 'import ' + is_type + '{ ' + ', '.join(kept) + ' } from ' + source + ';\n'
    text = pattern.sub(fix, text)
    open(path, 'w', encoding='utf-8').write(text)
    print(path.split('/src/')[-1], 'removed', len(removed), 'left', sorted(names - removed))
