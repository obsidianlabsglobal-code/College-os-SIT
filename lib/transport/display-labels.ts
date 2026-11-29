const labels = {
  scheduled:["ನಿಗದಿಯಾಗಿದೆ","Scheduled"], active:["ಪ್ರಯಾಣ ನಡೆಯುತ್ತಿದೆ","In progress"], completed:["ಮುಗಿದಿದೆ","Completed"],
  preparing:["ತಯಾರಿ ನಡೆಯುತ್ತಿದೆ","Preparing"], paused:["ಸೇವೆ ತಾತ್ಕಾಲಿಕವಾಗಿ ನಿಂತಿದೆ","Service paused"], delayed:["ಸೇವೆ ತಡವಾಗಿದೆ","Service delayed"],
  cancelled:["ರದ್ದಾಗಿದೆ","Cancelled"], open:["ಪರಿಹಾರ ಬಾಕಿ","Awaiting resolution"], resolved:["ಪರಿಹಾರವಾಗಿದೆ","Resolved"],
  pending:["ಪರಿಶೀಲನೆ ಬಾಕಿ","Awaiting review"], approved:["ಅನುಮೋದಿಸಲಾಗಿದೆ","Approved"], rejected:["ತಿರಸ್ಕರಿಸಲಾಗಿದೆ","Declined"],
  replacement:["ಬದಲಿ ಬಸ್","Replacement bus"], diversion:["ಮಾರ್ಗ ಬದಲಾವಣೆ","Diversion"], stop_change:["ನಿಲ್ದಾಣ ಬದಲಾವಣೆ","Stop change"],
  leave:["ರಜೆ","Leave"], swap:["ಪಾಳಿ ಬದಲಾವಣೆ","Duty swap"], duty:["ಚಾಲಕ ಸೇವೆ","Duty"],
  licence:["ಚಾಲನಾ ಪರವಾನಗಿ","Driver licence"], fitness:["ಬಸ್ ಫಿಟ್ನೆಸ್ ಪ್ರಮಾಣಪತ್ರ","Bus fitness certificate"],
  insurance:["ವಿಮೆ","Insurance"], permit:["ಪರವಾನಗಿ","Vehicle permit"], puc:["ಮಾಲಿನ್ಯ ಪ್ರಮಾಣಪತ್ರ","Pollution certificate"],
  initial:["ಮೊದಲ ಸೂಚನೆ","First notice"], update:["ನವೀಕರಣ","Update"], all_clear:["ಸಮಸ್ಯೆ ಪರಿಹಾರವಾಗಿದೆ","All-clear"],
  heavy_traffic:["ಸಂಚಾರ ದಟ್ಟಣೆ","Heavy traffic"], weather_flooding:["ಕೆಟ್ಟ ಹವಾಮಾನ ಅಥವಾ ಪ್ರವಾಹ","Bad weather or flooding"],
  road_block:["ರಸ್ತೆ ತಡೆ","Road closure"], driver_delayed:["ಹೊರಡುವಲ್ಲಿ ವಿಳಂಬ","Delayed departure"],
  breakdown:["ಬಸ್ ಕೆಟ್ಟಿದೆ","Breakdown"], puncture:["ಪಂಕ್ಚರ್","Flat tyre"], accident_no_injuries:["ಅಪಘಾತ · ಗಾಯವಿಲ್ಲ","Accident · no injuries reported"],
  accident_injury:["ಅಪಘಾತ · ಗಾಯವಾಗಿದೆ","Accident with injury"], fuel:["ಇಂಧನ ಸಮಸ್ಯೆ","Fuel issue"], route_diverted:["ಮಾರ್ಗ ಬದಲಾವಣೆ","Route diverted"],
  trip_cancelled:["ಪ್ರಯಾಣ ರದ್ದು","Trip cancelled"], pretrip_check:["ಪ್ರಯಾಣದ ಮುಂಚಿನ ಪರಿಶೀಲನೆ","Pre-trip check"],
  pre_trip_check:["ಪ್ರಯಾಣದ ಮುಂಚಿನ ಪರಿಶೀಲನೆ","Pre-trip check"], sos:["ತುರ್ತು ಸಹಾಯ","SOS"],
} as const;
export function transportLabel(key: string, locale: "kn" | "en" = "en") {
  if (!Object.hasOwn(labels,key)) return locale==="kn" ? "ವಿವರ ಲಭ್ಯವಿಲ್ಲ" : "Details unavailable";
  return labels[key as keyof typeof labels][locale==="kn"?0:1];
}
