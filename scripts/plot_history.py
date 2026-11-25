#!/usr/bin/env python3
"""Plot candidate sizes and savings from a compiler bundle's experiment history."""

import argparse
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COLORS = {
    'Parameter search / probe': '#2563eb', 'Inlining advisor': '#a855f7',
    'Regalloc advisor': '#d97706', 'Eviction advisor': '#db2777',
    'Cost-model patch': '#0d9488', 'Combined mechanisms': '#475569',
    'Other': '#78716c',
}


def first_value(record, names):
    return next((record[n] for n in names if record.get(n) is not None), None)


def byte_count(value):
    if value is None:
        return None
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0 or value != int(value):
        raise ValueError(f'invalid byte count: {value!r}')
    return int(value)


def passed(value):
    if isinstance(value, dict):
        if 'status' in value:
            return value['status'] == 'passed'
        return bool(value) and all(passed(v) for v in value.values())
    return value is True or value == 'passed'


def category(row):
    methods = row.get('methods', [])
    if len(methods) > 1:
        return 'Combined mechanisms'
    method = row.get('method', '')
    if methods:
        method = methods[0]
    if 'plus' in method or 'over_cost_model' in method:
        return 'Combined mechanisms'
    return {
        'autotune': 'Parameter search / probe', 'parameter_search': 'Parameter search / probe',
        'parameter_probe': 'Parameter search / probe', 'inlining': 'Inlining advisor',
        'regalloc': 'Regalloc advisor', 'eviction': 'Eviction advisor',
        'cost_model': 'Cost-model patch', 'llvm_cost_source': 'Cost-model patch',
    }.get(method, {
        'autotune': 'Parameter search / probe', 'inlining': 'Inlining advisor',
        'regalloc': 'Regalloc advisor', 'eviction': 'Eviction advisor',
        'cost_model': 'Cost-model patch',
    }.get(row.get('operation'), 'Other'))


def load_history(source):
    raw = json.loads(source.read_text())
    if not isinstance(raw, list) or not raw:
        raise ValueError('candidates.json must contain a nonempty array')
    baselines = {byte_count(first_value(r.get('result') or {},
                 ('baseline_bytes', 'baseline_text_bytes'))) for r in raw}
    baselines.discard(None)
    if len(baselines) != 1:
        raise ValueError('history must have exactly one known fixed baseline')
    baseline = baselines.pop()
    best = baseline
    rows = []
    previous_size, previous_id = baseline, "baseline"
    for index, row in enumerate(raw, 1):
        result = row.get('result') or {}
        parameters = row.get('parameters', {})
        if isinstance(parameters, list):
            parameters = {item['name']: item['value'] for item in parameters}
        size = byte_count(first_value(result, ('candidate_bytes', 'candidate_text_bytes', 'text_bytes')))
        eligible = (result.get('status') == 'completed' and passed(result.get('correctness'))
                    and size is not None)
        delta = size - previous_size if eligible else None
        improvement = max(0, best - size) if eligible else None
        if eligible:
            best = min(best, size)
        rows.append({
            'order': index, 'id': row.get('id', index), 'operation': row.get('operation', ''),
            'method': row.get('method', ''), 'category': category(row),
            'methods': row.get('methods', []),
            'status': result.get('status', 'unknown'), 'correctness': result.get('correctness'),
            'eligible': eligible, 'baseline_bytes': baseline, 'candidate_bytes': size,
            'saved_bytes': baseline - size if eligible else None, 'best_so_far_bytes': best,
            'previous_valid_id': previous_id, 'delta_bytes': delta,
            'new_best_saved_bytes': improvement,
            'hypothesis': row.get('rationale', row.get('hypothesis', '')), 'parameters': parameters,
        })
        if eligible:
            previous_size, previous_id = size, row.get("id", index)
    return baseline, rows


def render_line(baseline, rows, title, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import StrMethodFormatter

    plt.rcParams.update({'svg.fonttype': 'none', 'axes.spines.top': False,
                         'axes.spines.right': False})
    fig, ax = plt.subplots(figsize=(max(14, len(rows) * .4), 8))
    fig.subplots_adjust(left=.07, right=.98, top=.88, bottom=.34)
    x = [0] + [r['order'] for r in rows]
    # Missing measurements break the candidate line rather than appearing as zero.
    y = [baseline] + [r['candidate_bytes'] if r['eligible'] else float('nan') for r in rows]
    ax.plot(x, y, '-o', color='#2563eb', markersize=4, linewidth=1.5, label='Candidate size')
    ax.plot(x, [baseline] + [r['best_so_far_bytes'] for r in rows],
            color='#059669', linewidth=2, label='Best so far')
    ax.axhline(baseline, color='#64748b', linestyle='--', label=f'Baseline: {baseline:,} B')
    best = rows[-1]['best_so_far_bytes']
    selected = next((r for r in rows if r['eligible'] and r['candidate_bytes'] == best), None)
    if selected and best < baseline:
        ax.annotate(f"#{selected['id']}: {best:,} B (saved {baseline-best:,} B)",
                    (selected['order'], best), xytext=(-170, -30),
                    textcoords='offset points', color='#047857',
                    arrowprops={'arrowstyle':'-', 'color':'#047857'})
    ax.set_title(f'{title} | .text size by experiment', loc='left', fontsize=18, pad=15)
    ax.set_ylabel('.text bytes (lower is better)')
    ax.set_xticks([0] + [r['order'] for r in rows],
                 ['Base'] + [str(r['id']) for r in rows], fontsize=9)
    for row in rows:
        method, operation = row['method'], row['operation']
        if row['methods']:
            label = ' + '.join({'cost_model': 'Cost model', 'regalloc': 'Regalloc',
                               'inlining': 'Inlining', 'eviction': 'Eviction',
                               'autotune': 'Autotune'}.get(name, name)
                               for name in row['methods'])
        elif operation == 'autotune':
            label = 'Autotune' + (' + cost model' if 'cost_model' in method else '')
        elif operation == 'direct_evaluation':
            label = 'Flags'
            if 'cost_model' in method:
                label += ' + cost model'
            if 'regalloc' in method:
                label += ' + regalloc'
        else:
            label = {'cost_model': 'Cost-model patch', 'regalloc': 'Regalloc advisor',
                     'inlining': 'Inlining advisor', 'eviction': 'Eviction advisor'}.get(
                         operation, operation or method or 'Unknown')
            policy = row['parameters'].get('policy', {})
            if isinstance(policy, dict) and policy.get('mode'):
                label += ': ' + str(policy['mode'])
        ax.text(row['order'], -.09, label, transform=ax.get_xaxis_transform(),
                rotation=90, ha='center', va='top', fontsize=8,
                color=COLORS[row['category']])
    ax.yaxis.set_major_formatter(StrMethodFormatter('{x:,.0f}'))
    ax.margins(y=.15)
    ax.grid(alpha=.18)
    ax.legend(loc='upper right')
    fig.text(.07, .025, 'Missing or unvalidated results leave gaps. '
             'The green line retains the smallest validated result, even when later trials regress.',
             fontsize=9, color='#475569')
    for ext in ('png', 'svg'):
        fig.savefig(output / f'line.{ext}', dpi=160, facecolor='white')
    plt.close(fig)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='compiler bundle directory or candidates.json')
    parser.add_argument('--output-dir', type=Path, help='default: .runs/<bundle-name>/plots')
    parser.add_argument('--title', help='default: project name from config.json, or bundle name')
    args = parser.parse_args(argv)
    source = args.input / 'candidates.json' if args.input.is_dir() else args.input
    source = source.resolve()
    try:
        baseline, rows = load_history(source)
        config_path = source.with_name('config.json')
        config = json.loads(config_path.read_text()) if config_path.exists() else {}
        title = args.title or Path(config.get('project') or source.parent.name).name
        output = (args.output_dir or ROOT / '.runs' / source.parent.name / 'plots').resolve()
        output.mkdir(parents=True, exist_ok=True)
        render_line(baseline, rows, title, output)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    except ModuleNotFoundError as error:
        parser.error(f'{error}. Install plotting dependencies: pip install -r requirements.txt')
    print(output / 'line.png')


if __name__ == '__main__':
    main()
