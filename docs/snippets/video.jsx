export const Video = ({ children }) => {
  const figure = useRef(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      figure.current?.querySelector('video')?.play().catch(() => {});
    }
  }, []);

  return (
    <div ref={figure} className="video-figure">
      {children}
    </div>
  );
};
