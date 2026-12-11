export function MarionCodeAppIcon(props: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={props.className}
    >
      <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#2f6fed" />
      <path
        d="M6.75 16.5V7.5H9.1L12 12.1L14.9 7.5H17.25V16.5H15.1V10.85L12.75 14.5H11.25L8.9 10.85V16.5H6.75Z"
        fill="#ffffff"
      />
    </svg>
  );
}
