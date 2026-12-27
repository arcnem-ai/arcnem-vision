import { createContext, useContext } from "react";
import type { DocumentItem } from "@/features/documents/types";

/** What the gallery behind an open picture has loaded. */
export type GalleryDocuments = {
	documents: DocumentItem[];
	/** True when they are the answer to a search, which has its own order. */
	isSearchResult: boolean;
};

export const GalleryDocumentsContext = createContext<GalleryDocuments>({
	documents: [],
	isSearchResult: false,
});

export const useGalleryDocuments = () => useContext(GalleryDocumentsContext);
