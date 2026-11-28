// window.marion belongs in the application adapter.
export const documentation = "window.marion";
export const viewport = () => window.innerWidth;
export const platformAction = (props: { marion: () => void }) => props.marion();
