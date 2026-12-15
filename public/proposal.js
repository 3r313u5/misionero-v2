// area: canales
import { el, icon, p, button, capital, closeDialog, showDialog } from './ui.js'

const days = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
const sources = { initial: 'Inicial', ai: 'Chat web', web: 'Ajustes web', mcp: 'Asistente' }

export function conditions(rules) {
  if (rules.scenario === 'academia') {
    return 'Preferencia por el ' + rules.day + ' · Aforo del jueves de ' + rules.capacity + ' plazas'
  }
  const excluded = new Intl.ListFormat('es').format(rules.excludedDays)
  return rules.count + (rules.count === 1 ? ' hueco' : ' huecos') + ' de ' + rules.minutes +
    ' min · De ' + rules.start + ' a ' + rules.end + (excluded ? ' · Sin ' + excluded : '')
}

// Se preservan las reglas no editadas, incluso las recibidas desde el asistente.
export function correction(rules, data) {
  const change = { scenario: rules.scenario }
  const fields = rules.scenario === 'academia' ? ['day', 'capacity'] : ['count', 'minutes', 'start', 'end']
  for (const key of fields) {
    const value = typeof rules[key] === 'number' ? Number(data.get(key)) : data.get(key)
    if (value !== rules[key]) change[key] = value
  }
  if (rules.scenario === 'agenda') {
    const excluded = data.getAll('exclude')
    const excludeDays = excluded.filter(day => !rules.excludedDays.includes(day))
    const includeDays = rules.excludedDays.filter(day => !excluded.includes(day))
    if (excludeDays.length) change.excludeDays = excludeDays
    if (includeDays.length) change.includeDays = includeDays
  }
  return Object.keys(change).length > 1 ? change : null
}

function chips(legend, name, choices, selected, type = 'radio') {
  return el('fieldset', { class: 'chips' }, el('legend', {}, legend),
    ...choices.map(value => el('label', {},
      el('input', { type, name, value, checked: selected.includes(value) }),
      capital(String(value)))))
}

function field(title, control) {
  return el('label', { class: 'field' }, title, control)
}

function select(name, values, current) {
  return el('select', { name }, ...values.map(value =>
    el('option', { value, selected: value === current }, String(value))))
}

function agendaFields(rules) {
  const time = name => el('input', { type: 'time', name, required: true, value: rules[name] })
  return [
    el('div', { class: 'pair' },
      field('Huecos', select('count', [1, 2, 3, 4, 5], rules.count)),
      field('Duración en min', select('minutes', [15, 30, 45, 60, 75, 90, 105, 120], rules.minutes)),
      field('Desde', time('start')), field('Hasta', time('end'))),
    chips('Días que quieres excluir', 'exclude', days, rules.excludedDays, 'checkbox'),
  ]
}

export function edit({ rules, version }, save) {
  const fields = rules.scenario === 'agenda' ? agendaFields(rules) : [
    chips('Día preferido', 'day', ['jueves', 'viernes'], [rules.day]),
    chips('Plazas del jueves', 'capacity', [6, 7], [rules.capacity]),
  ]
  const submit = el('button', { type: 'submit', class: 'primary', disabled: true }, 'Aplicar cambios')
  const error = el('p', { class: 'attention', role: 'alert' })
  const form = el('form', { class: 'editor' }, ...fields, error,
    el('div', { class: 'actions' }, button('quiet', closeDialog, 'Cancelar'), submit))
  const validate = () => {
    const data = new FormData(form)
    const rangeError = rules.scenario === 'agenda' && data.get('start') >= data.get('end')
    error.textContent = rangeError ? 'La hora final debe ser posterior a la de inicio.' : ''
    submit.disabled = rangeError || !correction(rules, data)
  }
  form.addEventListener('input', validate)
  form.addEventListener('submit', event => {
    event.preventDefault()
    validate()
    if (!submit.disabled) save('propose', { version, change: correction(rules, new FormData(form)) })
  })
  showDialog('Ajustar condiciones', p('Al aplicar los cambios se recalculará la propuesta. Aún podrás revisarla.'), form)
}

function seats({ occupied, capacity }) {
  const free = capacity - occupied
  const label = free === 1 ? '1 libre' : free + ' libres'
  return el('span', { class: 'seats' },
    el('span', { class: 'seat-map', 'aria-hidden': 'true' },
      ...Array.from({ length: capacity }, (_, i) => icon('seat', i < occupied ? 'taken' : 'free'))),
    el('span', {}, occupied + ' de ' + capacity + ' plazas ocupadas', ' · ', el('strong', {}, label)))
}

function schedule(option) {
  const slots = option.slots.map(slot => el('span', { class: 'slot' },
    el('span', { class: 'day' }, capital(slot.day)),
    el('strong', { class: 'hours' }, slot.start, el('span', {}, ' – '), slot.end)))
  return el('span', { class: 'schedule' }, el('strong', { class: 'option-name' }, option.label),
    el('span', { class: option.capacity ? 'academy' : 'timeline' },
      ...slots, option.capacity ? seats(option) : null))
}

function review({ version, scenario, rules }, option, save) {
  const decide = action => save('decide', { version, optionId: option.id, action })
  const academy = scenario === 'academia'
  showDialog('Revisar propuesta ' + version,
    p(conditions(rules)), schedule(option),
    p(academy ? 'Si confirmas, reservarás una plaza ficticia en esta clase.' :
      'Si confirmas, guardarás todos estos huecos en la agenda ficticia. Tu calendario real queda intacto.'),
    p('Si descartas la propuesta, el caso se cerrará sin aplicarla. Ambas decisiones son definitivas para esta sesión.', 'note'),
    el('div', { class: 'actions' },
      button('secondary', () => decide('discard'), 'Descartar propuesta'),
      button('primary', () => decide('confirm'), academy ? 'Confirmar reserva' : 'Confirmar agenda')))
}

function decisionText(view) {
  if (view.decision.action === 'discard') return 'Propuesta descartada'
  return view.scenario === 'academia' ? 'Reserva confirmada' : 'Agenda confirmada'
}

function decisionNote(view) {
  if (view.decision.action === 'discard') return view.scenario === 'academia' ?
    'Se ha cerrado el caso sin reservar plaza.' : 'Se ha cerrado el caso sin guardar los huecos.'
  return view.scenario === 'academia' ? 'Se ha reservado una plaza ficticia.' :
    'Los huecos se han guardado en la agenda ficticia.'
}

export function proposal(view, save) {
  const { options, decision, rules, source, version } = view
  const label = 'Propuesta ' + version
  const card = el('section', { class: 'proposal', 'aria-labelledby': 'proposal-name' },
    el('div', { class: 'row' },
      el('h2', { id: 'proposal-name', class: 'eyebrow' }, label),
      el('span', { class: 'origin' }, sources[source])))
  if (decision) {
    const chosen = options.find(option => option.id === decision.optionId)
    card.append(el('h3', { class: 'result' },
      icon(decision.action === 'confirm' ? 'check' : 'close'), decisionText(view)),
    p(decisionNote(view)))
    if (chosen) card.append(schedule(chosen))
    return card
  }
  if (!options.length) {
    card.append(el('h3', { class: 'result' }, icon('time'), 'Sin disponibilidad'),
      p('Prueba a ajustar las condiciones para buscar otra opción.'))
    return card
  }
  if (rules.scenario === 'academia' && rules.day === 'jueves' && rules.capacity === 6) {
    card.append(el('p', { class: 'attention' }, icon('warn'), 'El jueves está completo. Las 6 plazas están ocupadas.'))
  }
  let selected = options[0]
  if (options.length > 1) {
    const choices = el('fieldset', { class: 'choices' }, el('legend', {}, 'Elige una opción para revisar'))
    for (const option of options) {
      const radio = el('input', { type: 'radio', name: 'option', value: option.id, checked: option === selected })
      radio.addEventListener('change', () => { selected = option })
      choices.append(el('label', {}, radio, schedule(option)))
    }
    card.append(choices)
  } else {
    card.append(schedule(selected))
  }
  const open = button('primary', () => review(view, selected, save), 'Revisar y decidir', icon('arrow'))
  open.setAttribute('aria-haspopup', 'dialog')
  card.append(el('div', { class: 'row decision-bar' }, el('span', {}, 'Pendiente de tu decisión'), open))
  return card
}
