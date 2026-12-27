import { useCallback, useEffect, useRef } from "react";

/** Tells work that ends later whether its component is still there. */
export function useIsMounted() {
	const isGoneRef = useRef(false);
	useEffect(() => {
		isGoneRef.current = false;
		return () => {
			isGoneRef.current = true;
		};
	}, []);
	return useCallback(() => !isGoneRef.current, []);
}
