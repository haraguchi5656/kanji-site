"""常用漢字(文化庁PDF) + 人名用漢字(別表第三) + KANJIDIC2 + 日本語の意味 → public/data/kanji.json
実行: python3 -I scripts/build_data.py  （リポジトリ直下から）
"""
import csv, gzip, json, re, subprocess, sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / 'data/raw'
OUT = ROOT / 'public/data/kanji.json'

def is_cjk(c):
    return '㐀' <= c <= '鿿' or ord(c) >= 0x20000 or c == '々'

# --- 常用漢字表PDF（本表）---------------------------------------------
txt = subprocess.run(['pdftotext', '-layout', str(RAW / 'bunka/joyokanjihyo_20101130.pdf'), '-'],
                     capture_output=True, text=True, check=True).stdout
pages = txt.split('\f')
start = next(i for i, p in enumerate(pages) if re.search(r'本\s+表', p[:300]) and '漢' in p[:600])
HEAD = re.compile(r'^(\s{6,18})(\S)(?:(?:（[^）]*）|［[^］]*］)\s*|\s+)(.*)$')
joyo = []
cur = None
stop = False
for p in pages[start:]:
    for line in p.split('\n'):
        if re.match(r'^\s*付\s*表\s*$', line):
            stop = True; break
        m = HEAD.match(line)
        if m and is_cjk(m.group(2)) and not m.group(3).startswith('字'):
            old = re.search(r'（([^）]+)）', line[:30])
            cur = {'char': m.group(2), 'old': old.group(1).strip() if old and old.group(1).strip() else '', 'rd': []}
            joyo.append(cur)
            toks = m.group(3).split()
        elif cur and line.strip():
            indent = len(line) - len(line.lstrip())
            toks = line.split() if indent <= 36 else []
        else:
            continue
        if toks and re.fullmatch(r'[ァ-ヶぁ-んー]+', toks[0]):
            cur['rd'].append(toks[0])
    if stop: break

dups = sorted({e['char'] for e in joyo if sum(1 for x in joyo if x['char'] == e['char']) > 1})

# --- KANJIDIC2 --------------------------------------------------------
raw = gzip.open(RAW / 'kanjidic2/kanjidic2.xml.gz', 'rt', encoding='utf-8').read()
raw = re.sub(r'<!DOCTYPE.*?\]>', '', raw, flags=re.S)   # 内部DTDは使わない
kd = {}
for c in ET.fromstring(raw).findall('character'):
    ch = c.findtext('literal'); m = c.find('misc'); rm = c.find('reading_meaning')
    on, kun, nanori, mean = [], [], [], []
    if rm is not None:
        for r in rm.iter('reading'):
            if r.get('r_type') == 'ja_on': on.append(r.text)
            if r.get('r_type') == 'ja_kun': kun.append(r.text)
        nanori = [n.text for n in rm.findall('nanori')]
        mean = [x.text for x in rm.iter('meaning') if x.get('m_lang') is None]
    g = m.findtext('grade')
    kd[ch] = dict(strokes=int(m.findtext('stroke_count')), grade=int(g) if g else None,
                  on=on, kun=kun, nanori=nanori, meaning_en=mean)

# --- 結合 ---------------------------------------------------------------
joyo_set = {e['char'] for e in joyo}
kd_joyo = {k for k, v in kd.items() if v['grade'] in (1, 2, 3, 4, 5, 6, 8)}
report = {'joyo_pdf': len(joyo), 'joyo_pdf_unique': len(joyo_set), 'joyo_pdf_dups': ''.join(dups), 'joyo_kanjidic2': len(kd_joyo),
          'joyo_pdf_missing_vs_kd': ''.join(sorted(kd_joyo - joyo_set)),
          'joyo_pdf_extra_vs_kd': ''.join(sorted(joyo_set - kd_joyo))}

items = []
for e in joyo:
    k = kd.get(e['char'], {})
    items.append(dict(c=e['char'], cat='joyo', old=e['old'] or None,
                      yomi_joyo=e['rd'], **{x: k.get(x) for x in ('strokes', 'grade', 'on', 'kun', 'nanori', 'meaning_en')}))
nokd = []
for r in csv.DictReader(open(ROOT / 'data/processed/jinmei_wikipedia.csv', encoding='utf-8')):
    k = kd.get(r['char'])
    if k is None: nokd.append(r['char'])
    k = k or {}
    items.append(dict(c=r['char'], cat='jinmei' if r['table'] == '一' else 'jinmei_variant',
                      variant_of=r['pair_of'] or None, kind=r['kind'] or None, year=r['year'] or None,
                      **{x: k.get(x) for x in ('strokes', 'grade', 'on', 'kun', 'nanori', 'meaning_en')}))
report.update(total=len(items), jinmei=sum(i['cat'] == 'jinmei' for i in items),
              jinmei_variant=sum(i['cat'] == 'jinmei_variant' for i in items),
              jinmei_not_in_kanjidic2=''.join(nokd))
# --- 日本語の意味（監査済み。data/processed/meaning_ja.tsv）---------------
mj = {r['char']: r for r in csv.DictReader(open(ROOT / 'data/processed/meaning_ja.tsv', encoding='utf-8'), delimiter='\t')}
nomj = ''.join(i['c'] for i in items if i['c'] not in mj)
for i in items:
    r = mj.get(i['c'])
    i['meaning_ja'] = r['meaning_ja'] if r else None
    i['meaning_ja_conf'] = r['conf'] if r else None
report['meaning_ja_missing'] = nomj
assert not nomj, report
assert len(joyo) == 2136 and not dups and not nokd, report
assert report['total'] == 3000, report
OUT.write_text(json.dumps(items, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
json.dump(report, sys.stdout, ensure_ascii=False, indent=1)
