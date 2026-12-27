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

/** "23 Dec" */
export function shortDay(iso: string) {
	return day.format(new Date(iso));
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

/** "420 ms" or "1,204 ms" */
export function milliseconds(ms: number) {
	return `${ms.toLocaleString("en-US")} ms`;
}

/** "420 ms", "4.2 s", "2 min" or "1 min 12 s" */
export function duration(start: string, end: string) {
	const ms = new Date(end).getTime() - new Date(start).getTime();
	if (ms < 1000) return milliseconds(ms);
	if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
	const seconds = Math.round(ms / 1000);
	const minutes = `${Math.floor(seconds / 60)} min`;
	return seconds % 60 ? `${minutes} ${seconds % 60} s` : minutes;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", or "23 Dec" */
export function timeAgo(iso: string) {
	const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.floor(hours / 24);
	return days < 7 ? `${days} d ago` : day.format(new Date(iso));
}
