export function PdfLoadingSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[660px] space-y-5 mt-2 animate-pulse">
      {[0, 1].map((idx) => (
        <div
          key={idx}
          className="bg-white border border-[#E6E4DD] rounded-[2px] shadow-xs p-10 space-y-4 h-[780px]"
        >
          <div className="h-5 w-2/3 bg-[#EFECE5] rounded" />
          <div className="h-3 w-1/3 bg-[#F3F1EC] rounded" />
          <div className="pt-4 space-y-2.5">
            <div className="h-3 w-full bg-[#F3F1EC] rounded" />
            <div className="h-3 w-11/12 bg-[#F3F1EC] rounded" />
            <div className="h-3 w-4/5 bg-[#F3F1EC] rounded" />
          </div>
          <div className="mt-6 h-44 w-full bg-[#F7F5F0] border border-[#EFECE5] rounded" />
          <div className="pt-4 space-y-2.5">
            <div className="h-3 w-full bg-[#F3F1EC] rounded" />
            <div className="h-3 w-5/6 bg-[#F3F1EC] rounded" />
            <div className="h-3 w-11/12 bg-[#F3F1EC] rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}
