// Structural DOM checks: each tests a member that only its interface defines, so the checks accept
// nodes from another realm where `instanceof` would not.

export const isElement = (target: EventTarget): target is Element => "closest" in target;

export const isHtmlElement = (target: EventTarget): target is HTMLElement =>
    isElement(target) && "innerText" in target;

export const isDialogElement = (target: EventTarget): target is HTMLDialogElement =>
    isHtmlElement(target) && "showModal" in target;

export const isImageElement = (target: EventTarget): target is HTMLImageElement =>
    isHtmlElement(target) && "naturalWidth" in target;
