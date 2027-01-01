/**
 * The widget library: five parts that every widget is put together from.
 *
 *   KpiCard  one figure and how it changed      Form    something to fill in and send
 *   Chart    a trend or a ranking               Report  work that takes time, then its result
 *   Table    rows to read or look up
 *
 * They only draw what they are given. They never call a tool, add up figures or
 * know which company this is: the widget around them does the calling, and the
 * server does the rest. When the MODEL should pick which one is written in
 * src/widgets/library.ts, because the model reads the server, not this folder.
 */
export { Part, type PartProps } from "./Part";
export { KpiCard, KpiRow, type KpiCardProps } from "./KpiCard";
export { Chart, type Bar, type ChartProps } from "./Chart";
export { Table, type Column, type TableProps } from "./Table";
export { Form, Field, Confirm, type FormProps, type ConfirmProps } from "./Form";
export { Report, type ReportProps, type Stage } from "./Report";
