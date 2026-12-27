// The dashboard is in English, so dates are too, and hours count to 24. Only a
// browser knows the time zone of the reader: do not call these on the server.
const time = new Intl.DateTimeFormat("en-GB", {
	hour: "2-digit",
	minute: "2-digit",
});
const day = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "short",
});
const longDay = new Intl.DateTimeFormat("en-GB", {
	weekday: "long",
	day: "numeric",
	month: "long",
});

export function startOfToday() {
	return new Date(new Date().setHours(0, 0, 0, 0));
}

function isToday(iso: string) {
	return new Date(iso).toDateString() === new Date().toDateString();
}

/** "09:42", or "23 Dec" for another day. */
export function shortTime(iso: string) {
	return (isToday(iso) ? time : day).format(new Date(iso));
}

/** "09:42", or "23 Dec, 09:42" for another day. */
export function exactTime(iso: string) {
	const date = new Date(iso);
	return isToday(iso)
		? time.format(date)
		: `${day.format(date)}, ${time.format(date)}`;
}

/** "Today 09:42", or "23 Dec, 09:42" for another day. */
export function dayAndTime(iso: string) {
	return isToday(iso) ? `Today ${exactTime(iso)}` : exactTime(iso);
}

/** "24 Dec 2026, 09:42" */
export function fullTime(iso: string) {
	return new Date(iso).toLocaleString("en-GB", {
		dateStyle: "medium",
		timeStyle: "short",
	});
}

/** "Thursday 24 December" */
export function today() {
	return longDay.format(new Date()).replace(",", "");
}
