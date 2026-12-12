/**
 * The value of a field out of an event.
 *
 * The kit passes the event on in two ways: SelectField gives the raw DOM
 * event, and TextField a wrapper with the raw event inside (event.detail).
 * So the value is taken from what actually arrived and not from what sits in
 * the component state: the state may lag when a "change" event arrives
 * without an "input".
 */
export function fieldValue(event, fallback = '') {
  const source = event && event.detail && event.detail.target ? event.detail : event;
  const value = source && source.target ? source.target.value : undefined;
  return typeof value === 'string' ? value.trim() : fallback;
}
