const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

/** Controls that own their own pointer and key input; gestures started on them are ignored. */
const INTERACTIVE_SELECTOR = "a,button,input,textarea,select,[contenteditable]";

/** Event targets can also be windows, documents, or text nodes. */
const isElement = (target: Event["target"]): target is Element =>
    target !== null && "nodeType" in target && target.nodeType === Node.ELEMENT_NODE;

/** Every element in the HTML namespace is an `HTMLElement`. */
export const isHtmlElement = (element: Element): element is HTMLElement =>
    element.namespaceURI === HTML_NAMESPACE;

/** Whether an event started on, or inside, an interactive control. */
export const isInteractiveTarget = (target: Event["target"]): boolean =>
    isElement(target) && target.closest(INTERACTIVE_SELECTOR) !== null;
