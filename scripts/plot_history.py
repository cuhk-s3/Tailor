#!/usr/bin/env python3
"""Plot code size or runtime by experiment from a compiler bundle's experiment history."""

import argparse
import json
import math
from pathlib import Path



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


def runtime_percent(result):
    baseline, candidate = result.get('baseline_seconds'), result.get('candidate_seconds')
    for seconds in (baseline, candidate):
        if seconds is not None and (type(seconds) not in (int, float)
                                    or not math.isfinite(seconds) or seconds <= 0):
            raise ValueError(f'invalid runtime in seconds: {seconds!r}')
    if baseline is not None and candidate is not None:
        return 100 * candidate / baseline
    return None


def load_history(source):
    raw = json.loads(source.read_text())
    if not isinstance(raw, list) or not raw:
        raise ValueError('candidates.json must contain a nonempty array')
    results = [row.get('result') or {} for row in raw]
    runtime = any('baseline_seconds' in result for result in results)
    if runtime:
        if any('baseline_bytes' in result for result in results):
            raise ValueError('history contains mixed objectives')
        unit = 'percent'
        baseline = 100
    else:
        unit = 'bytes'
        baselines = {byte_count(first_value(result, ('baseline_bytes', 'baseline_text_bytes')))
                     for result in results}
        baselines.discard(None)
        if len(baselines) != 1:
            raise ValueError('history must have exactly one known fixed baseline')
        baseline = baselines.pop()
    best = baseline
    rows = []
    previous_score, previous_id = baseline, "baseline"
    for index, row in enumerate(raw, 1):
        result = row.get('result') or {}
        parameters = row.get('parameters', {})
        if isinstance(parameters, list):
            parameters = {item['name']: item['value'] for item in parameters}
        if runtime:
            value = runtime_percent(result)
        else:
            value = byte_count(first_value(result, ('candidate_bytes', 'candidate_text_bytes', 'text_bytes')))
        eligible = (result.get('status') == 'completed' and passed(result.get('correctness'))
                    and value is not None)
        delta = value - previous_score if eligible else None
        improvement = max(0, best - value) if eligible else None
        if eligible:
            best = min(best, value)
        rows.append({
            'order': index, 'id': row.get('id', index), 'operation': row.get('operation', ''),
            'method': row.get('method', ''), 'category': category(row),
            'methods': row.get('methods', []),
            'status': result.get('status', 'unknown'), 'correctness': result.get('correctness'),
            'eligible': eligible, f'baseline_{unit}': baseline, f'candidate_{unit}': value,
            f'saved_{unit}': baseline - value if eligible else None, f'best_so_far_{unit}': best,
            'previous_valid_id': previous_id, f'delta_{unit}': delta,
            f'new_best_saved_{unit}': improvement,
            'hypothesis': row.get('rationale', row.get('hypothesis', '')), 'parameters': parameters,
        })
        if eligible:
            previous_score, previous_id = value, row.get("id", index)
    return baseline, rows


def render_line(baseline, rows, title, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import StrMethodFormatter

    plt.rcParams.update({'svg.fonttype': 'none', 'axes.spines.top': False,
                         'axes.spines.right': False})
    fig, (ax, matrix) = plt.subplots(
        2, 1, sharex=True, figsize=(max(14, len(rows) * .55), 9),
        gridspec_kw={'height_ratios': [3.5, 1.25], 'hspace': .12})
    fig.subplots_adjust(left=.12, right=.98, top=.85, bottom=.08)
    runtime = 'candidate_percent' in rows[0]
    unit = 'percent' if runtime else 'bytes'
    metric = 'Runtime relative to paired baseline' if runtime else '.text size'

    def format_value(value):
        return f'{value:.2f}%' if runtime else f'{value:,} B'

    x = [0] + [r['order'] for r in rows]
    # Missing measurements break the candidate line rather than appearing as zero.
    y = [baseline] + [r[f'candidate_{unit}'] if r['eligible'] else float('nan') for r in rows]
    ax.plot(x, y, '-o', color='#2563eb', markersize=4, linewidth=1.5,
            label='Candidate runtime' if runtime else 'Candidate size')
    ax.plot(x, [baseline] + [r[f'best_so_far_{unit}'] for r in rows],
            color='#059669', linewidth=2, label='Best so far')
    ax.axhline(baseline, color='#64748b', linestyle='--', label=f'Baseline: {format_value(baseline)}')
    best = rows[-1][f'best_so_far_{unit}']
    selected = next((r for r in rows if r['eligible'] and r[f'candidate_{unit}'] == best), None)
    if selected and best < baseline:
        savings = f'{100 - best:.2f}% less time' if runtime else f'saved {baseline - best:,} B'
        ax.annotate(f"#{selected['id']}: {format_value(best)} ({savings})",
                    (selected['order'], best), xytext=(-170, -30),
                    textcoords='offset points', color='#047857',
                    arrowprops={'arrowstyle':'-', 'color':'#047857'})
    ax.set_title(f'{title} | {metric} by experiment', loc='left', fontsize=20, pad=55)
    ax.set_ylabel('Runtime (% of baseline)' if runtime else '.text bytes (lower is better)', fontsize=13)
    ax.tick_params(axis='y', labelsize=12)
    ax.set_xticks([0] + [r['order'] for r in rows],
                 ['Base'] + [str(r['id']) for r in rows], fontsize=12)
    ax.tick_params(axis='x', labelbottom=False)
    method_labels = {'autotune': 'Autotune', 'inlining': 'Inlining',
                     'regalloc': 'Regalloc', 'eviction': 'Eviction',
                     'cost_model': 'Cost model'}
    selections = []
    for row in rows:
        active = set(row['methods'])
        if not active:
            # Histories written before structured delivery used free-form method names.
            description = row['method'] + ' ' + row['operation']
            active = {name for name in method_labels if name in description}
            if any(name in description for name in
                   ('parameter_search', 'parameter_probe', 'direct_evaluation')):
                active.add('autotune')
            if 'llvm_cost_source' in description:
                active.add('cost_model')
        if not active:
            active.add('other')
        selections.append(active)
    extras = sorted(set().union(*selections) - method_labels.keys())
    method_labels.update({name: 'Other' if name == 'other' else name for name in extras})
    methods = list(method_labels)
    for index in range(len(methods)):
        if index % 2 == 0:
            matrix.axhspan(index - .5, index + .5, color='#f1f5f9', zorder=0)
    for row, active in zip(rows, selections):
        positions = [i for i, name in enumerate(methods) if name in active]
        color = '#475569'
        if len(positions) > 1:
            matrix.plot([row['order']] * 2, [min(positions), max(positions)],
                        color=color, linewidth=2, zorder=2)
        matrix.scatter([row['order']] * len(positions), positions,
                       color=color, s=62, zorder=3)
    matrix.set_yticks(range(len(methods)), list(method_labels.values()), fontsize=13)
    matrix.set_ylim(len(methods) - .5, -.5)
    matrix.tick_params(axis='y', length=0, pad=12)
    matrix.tick_params(axis='x', labelsize=12, length=0, pad=10)
    for spine in matrix.spines.values():
        spine.set_visible(False)
    ax.yaxis.set_major_formatter(StrMethodFormatter('{x:.2f}%' if runtime else '{x:,.0f}'))
    ax.margins(y=.15)
    ax.grid(alpha=.18)
    ax.legend(loc='upper left', bbox_to_anchor=(0, 1.02),
              ncol=3, fontsize=12, frameon=False)
    for ext in ('png', 'svg'):
        fig.savefig(output / f'line.{ext}', dpi=160, facecolor='white',
                    bbox_inches='tight', pad_inches=.3)
    plt.close(fig)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='compiler bundle directory or candidates.json')
    parser.add_argument('--output-dir', type=Path, help='default: directory containing candidates.json')
    parser.add_argument('--title', help='default: project name from config.json, or bundle name')
    args = parser.parse_args(argv)
    source = args.input / 'candidates.json' if args.input.is_dir() else args.input
    source = source.resolve()
    try:
        baseline, rows = load_history(source)
        config_path = source.with_name('config.json')
        config = json.loads(config_path.read_text()) if config_path.exists() else {}
        title = args.title or Path(config.get('project') or source.parent.name).name
        output = (args.output_dir or source.parent).resolve()
        output.mkdir(parents=True, exist_ok=True)
        render_line(baseline, rows, title, output)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    except ModuleNotFoundError as error:
        parser.error(f'{error}. Install plotting dependencies: pip install -r requirements.txt')
    print(output / 'line.png')


if __name__ == '__main__':
    main()
